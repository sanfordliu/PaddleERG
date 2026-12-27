import { AccountError } from '../account/errors';
import { getAccountStore, GOALS_CONV_KEY, GOALS_KEY, SAFETY_KEY } from '../account/store';
import { getAiConfig, isAiConfigured } from './config';
import { AI_LIMITS, estimateTokens } from './limits';
import { getModelClient } from './model';
import { parseGoalsReply, prefillDraft } from './goalsParse';
import { goalsPrompt, goalsRepairPrompt } from './goalsPrompt';
import {
  CONVERSATION_TTL_MS,
  EMPTY_GOALS,
  MAX_GOAL_QUESTIONS,
  type ConfirmGoalsBody,
  type ConfirmedGoals,
  type GoalDraft,
  type GoalTextBody,
  type GoalsConversation,
  type GoalsReply,
  type GoalsTurnBody,
  type PutGoalsBody,
} from './goalsSchema';
import { formatConfirmedGoalsAsText, readGoalText, writeGoalText } from './goalText';
import { loadKnownGoalContext, readConfirmedGoals } from './known';
import { assertNoPrivateData } from './privacy';
import { costMicros } from './prices';
import { reserveCall, settleCall } from './spend';

function logAi(fields: Record<string, unknown>) {
  console.log(JSON.stringify({ event: 'ai_call', ...fields }));
}

async function invoke(system: string, user: string) {
  const model = getModelClient();
  let lastError: unknown;
  for (let attempt = 0; attempt < AI_LIMITS.attempts; attempt++) {
    try {
      return await model.complete({ system, user });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Model failed');
}

function expired(conversation: GoalsConversation, now = Date.now()): boolean {
  return conversation.expiresAt <= now;
}

async function readConversation(userId: string, now = Date.now()): Promise<GoalsConversation | null> {
  const store = getAccountStore();
  const doc = await store.getJsonDocument(userId, GOALS_CONV_KEY);
  if (!doc) return null;
  const conversation = doc.data as GoalsConversation;
  if (!conversation?.startedAt || expired(conversation, now)) {
    await store.deleteDocument(userId, GOALS_CONV_KEY);
    return null;
  }
  return conversation;
}

async function writeConversation(userId: string, conversation: GoalsConversation): Promise<void> {
  const store = getAccountStore();
  const current = await store.getJsonDocument(userId, GOALS_CONV_KEY);
  await store.putJsonDocument(userId, GOALS_CONV_KEY, conversation, current?.version ?? null);
}

export async function readGoalsState(userId: string) {
  const store = getAccountStore();
  const [goalsDoc, conversation, goalText] = await Promise.all([
    store.getJsonDocument(userId, GOALS_KEY),
    readConversation(userId),
    readGoalText(userId),
  ]);
  return {
    confirmed: readConfirmedGoals(goalsDoc?.data),
    version: goalsDoc?.version ?? null,
    updatedAt: goalsDoc?.updatedAt ?? null,
    text: goalText.text,
    textVersion: goalText.version,
    textUpdatedAt: goalText.updatedAt,
    conversation: conversation
      ? {
          statement: conversation.statement,
          answers: conversation.answers,
          questionsAsked: conversation.questionsAsked,
          draft: conversation.draft,
          lastReply: conversation.lastReply,
          expiresAt: conversation.expiresAt,
        }
      : null,
  };
}

export async function confirmGoals(userId: string, body: ConfirmGoalsBody) {
  const store = getAccountStore();
  const current = await store.getJsonDocument(userId, GOALS_KEY);
  const saved = await store.putJsonDocument(
    userId,
    GOALS_KEY,
    body.goals,
    body.version ?? current?.version ?? null
  );
  await store.deleteDocument(userId, GOALS_CONV_KEY).catch(() => undefined);
  const textState = await readGoalText(userId);
  const text = formatConfirmedGoalsAsText(body.goals);
  const written = await writeGoalText(userId, text, textState.version);
  return {
    confirmed: body.goals,
    version: saved.version,
    updatedAt: saved.updatedAt,
    text: written.text,
    textVersion: written.version,
  };
}

export async function saveGoalText(userId: string, body: GoalTextBody) {
  const written = await writeGoalText(userId, body.text, body.version ?? null);
  return { text: written.text, version: written.version, updatedAt: written.updatedAt };
}

export async function putGoals(userId: string, body: PutGoalsBody) {
  if ('text' in body) return saveGoalText(userId, body);
  return confirmGoals(userId, body);
}

export async function discardConversation(userId: string): Promise<void> {
  await getAccountStore().deleteDocument(userId, GOALS_CONV_KEY);
}

export async function readSafety(userId: string): Promise<{ acknowledged: boolean }> {
  const doc = await getAccountStore().getJsonDocument(userId, SAFETY_KEY);
  return { acknowledged: Boolean((doc?.data as { acknowledged?: unknown } | undefined)?.acknowledged) };
}

export async function putSafety(userId: string): Promise<{ acknowledged: boolean }> {
  const store = getAccountStore();
  const current = await store.getJsonDocument(userId, SAFETY_KEY);
  await store.putJsonDocument(userId, SAFETY_KEY, { acknowledged: true, at: Date.now() }, current?.version ?? null);
  return { acknowledged: true };
}

export interface GoalsTurnResult {
  reply: GoalsReply | null;
  conversation: Awaited<ReturnType<typeof readGoalsState>>['conversation'];
  notice: string | null;
}

export async function takeGoalsTurn(userId: string, input: GoalsTurnBody): Promise<GoalsTurnResult> {
  if (!isAiConfigured()) {
    throw new AccountError(503, 'ai_off', 'AI is switched off');
  }
  const store = getAccountStore();
  if (!(await store.getAiConsent(userId))) {
    throw new AccountError(403, 'ai_consent', 'Turn on AI first');
  }

  const now = Date.now();
  const restart = Boolean(input.statement?.trim());
  const existing = restart ? null : await readConversation(userId, now);
  if (restart) await store.deleteDocument(userId, GOALS_CONV_KEY).catch(() => undefined);
  const statement = input.statement?.trim() || existing?.statement;
  if (!statement) {
    throw new AccountError(400, 'invalid_request', 'State a goal in your own words');
  }
  if (existing && !input.answer?.trim()) {
    throw new AccountError(400, 'invalid_request', 'Answer the current question');
  }

  const known = await loadKnownGoalContext(userId);
  const confirmedDoc = await store.getJsonDocument(userId, GOALS_KEY);
  known.confirmed = readConfirmedGoals(confirmedDoc?.data);

  const answers = [...(existing?.answers ?? [])];
  if (input.answer?.trim()) answers.push(input.answer.trim());
  const questionsAsked = existing?.questionsAsked ?? 0;
  const draft = prefillDraft(existing?.draft ?? EMPTY_GOALS, known, statement);

  const promptInput = { statement, answers, draft, known, questionsAsked };
  try {
    assertNoPrivateData(promptInput);
  } catch {
    throw new AccountError(400, 'invalid_request', 'The request is not valid');
  }
  const prompt = goalsPrompt(promptInput);
  const inputTokens = estimateTokens(prompt.system) + estimateTokens(prompt.user);
  if (inputTokens > AI_LIMITS.maxInputTokens) {
    throw new AccountError(400, 'invalid_request', 'The request is too large');
  }

  const { modelId } = getAiConfig();
  const reserved = await reserveCall(userId, modelId);
  const started = Date.now();
  let actual = 0;
  let reply: GoalsReply | null = null;
  let notice: string | null = 'AI is unavailable right now';
  let outcome = 'unavailable';
  let usedIn = 0;
  let usedOut = 0;

  try {
    let modelReply = await invoke(prompt.system, prompt.user);
    usedIn += modelReply.inputTokens;
    usedOut += modelReply.outputTokens;
    try {
      reply = parseGoalsReply(modelReply.text, draft, known, questionsAsked, MAX_GOAL_QUESTIONS);
      outcome = 'ok';
      notice = null;
    } catch (error) {
      const repair = goalsRepairPrompt(
        modelReply.text,
        error instanceof Error ? error.message : 'invalid'
      );
      modelReply = await invoke(repair.system, repair.user);
      usedIn += modelReply.inputTokens;
      usedOut += modelReply.outputTokens;
      try {
        reply = parseGoalsReply(modelReply.text, draft, known, questionsAsked, MAX_GOAL_QUESTIONS);
        outcome = 'repaired';
        notice = null;
      } catch {
        reply = null;
        notice = 'AI is unavailable right now';
        outcome = 'invalid';
      }
    }
    usedIn = Math.min(usedIn, AI_LIMITS.maxInputTokens * AI_LIMITS.attempts);
    usedOut = Math.min(usedOut, AI_LIMITS.maxOutputTokens * AI_LIMITS.attempts);
    actual = costMicros(modelId, usedIn, usedOut);
  } catch {
    reply = null;
    notice = 'AI is unavailable right now';
    outcome = 'unavailable';
    actual = reserved;
  } finally {
    await settleCall(userId, reserved, actual);
    logAi({
      feature: 'goals_conversation',
      model: modelId,
      inputTokens: usedIn,
      outputTokens: usedOut,
      costMicros: actual,
      durationMs: Date.now() - started,
      result: outcome,
    });
  }

  const nextQuestions = questionsAsked + (reply?.nextQuestion ? 1 : 0);
  const conversation: GoalsConversation = {
    startedAt: existing?.startedAt ?? now,
    updatedAt: now,
    expiresAt: (existing?.startedAt ?? now) + CONVERSATION_TTL_MS,
    statement,
    answers,
    questionsAsked: reply ? Math.min(nextQuestions, MAX_GOAL_QUESTIONS) : questionsAsked,
    draft: reply?.goals ?? draft,
    lastReply: reply ?? existing?.lastReply ?? null,
  };
  await writeConversation(userId, conversation);
  const state = await readGoalsState(userId);
  return { reply, conversation: state.conversation, notice };
}

export type { ConfirmedGoals, GoalDraft };
