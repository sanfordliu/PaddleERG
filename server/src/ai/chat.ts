import { randomBytes } from 'crypto';
import { z } from 'zod';
import { AccountError } from '../account/errors';
import { getAccountStore } from '../account/store';
import { callMcpTool } from '../mcp/tools';
import { parseChatQuestion, type ChatQuestion } from './chatQuestion';
import {
  coachingSystem,
  coachingTools,
  decode,
  minutes,
  planForModel,
  proposePlan,
  record,
  safeContext,
  visibleText,
  workoutInput,
} from './coaching';
import { getAiConfig, isAiConfigured } from './config';
import { AI_LIMITS, CHAT_LIMITS, estimateTokens } from './limits';
import { readPlanForCoach, type PlanView } from './plan';
import { proposeWorkout, readProposedWorkoutForCoach, type ProposedWorkoutView } from './proposedWorkout';
import { getModelClient, type ModelChatMessage, type ModelChatReply } from './model';
import { costMicros } from './prices';
import { assertNoPrivateData, containsPrivateData } from './privacy';
import { reserveCall, settleCall } from './spend';
import { loadWorkoutBuildContext } from './workoutContext';

const credentials = new Map<string, { userId: string; expiresAt: number }>();

export const chatBody = z.strictObject({
  intent: z.enum(['goal', 'workout', 'plan']),
  messages: z
    .array(
      z.strictObject({
        role: z.enum(['user', 'assistant']),
        text: z.string().max(4000),
      })
    )
    .min(1)
    .max(40),
});

export type ChatBody = z.infer<typeof chatBody>;

function logAi(fields: Record<string, unknown>) {
  console.log(JSON.stringify({ event: 'ai_call', ...fields }));
}

/** Short-lived internal credential for one chat turn. The Settings MCP token is not used. */
export function mintChatCredential(userId: string, now = Date.now()): string {
  const token = randomBytes(24).toString('base64url');
  credentials.set(token, { userId, expiresAt: now + 180_000 });
  return token;
}

function userForChatCredential(token: string, now = Date.now()): string | null {
  const found = credentials.get(token);
  if (!found || found.expiresAt <= now) {
    credentials.delete(token);
    return null;
  }
  return found.userId;
}

async function withDeadline<T>(run: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(controller.signal),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          const error = new Error('Coaching chat timed out');
          error.name = 'TimeoutError';
          reject(error);
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Removes duplicate stored representations from library results sent to the coach. */
function compactWorkouts(result: unknown): unknown {
  const data = record(result);
  const compact = (value: unknown) => {
    const item = record(value);
    const workout = record(item.workout);
    const ai = record(item.ai);
    const totals = record(item.totals);
    return {
      id: item.id,
      name: workout.name,
      ...(ai.draft ? { draft: ai.draft } : { blocks: workout.blocks }),
      totalSeconds: totals.seconds ?? null,
    };
  };
  return {
    saved: Array.isArray(data.saved) ? data.saved.map(compact) : [],
    builtIn: Array.isArray(data.builtIn) ? data.builtIn.map(compact) : [],
  };
}

export async function takeChatTurn(userId: string, body: ChatBody) {
  if (!isAiConfigured()) {
    throw new AccountError(503, 'ai_off', 'AI is switched off');
  }
  const store = getAccountStore();
  if (!(await store.getAiConsent(userId))) {
    throw new AccountError(403, 'ai_consent', 'Turn on AI first');
  }

  const credential = mintChatCredential(userId);
  const actingUser = userForChatCredential(credential);
  if (actingUser !== userId) {
    throw new AccountError(401, 'unauthorized', 'Sign in again to continue');
  }

  try {
    assertNoPrivateData(body.messages);
  } catch {
    credentials.delete(credential);
    throw new AccountError(400, 'invalid_request', 'The request is not valid');
  }

  const { modelId } = getAiConfig();
  const reserved = await reserveCall(userId, modelId, Date.now(), CHAT_LIMITS.lockMs).catch((error: unknown) => {
    credentials.delete(credential);
    throw error;
  });
  const started = Date.now();
  let usedIn = 0;
  let usedOut = 0;
  let text = 'AI is unavailable right now';
  let outcome = 'unavailable';
  let question: ChatQuestion | null = null;
  let errorName = '';
  let errorMessage = '';
  const savedWorkoutIds: string[] = [];
  let proposedPlan: PlanView | null = null;
  let proposedWorkout: ProposedWorkoutView | null = null;
  let steps = 0;

  const interrupted = (message: string): string => {
    if (proposedPlan) return 'Here is the proposed plan. You can accept it or ask for a change.';
    if (proposedWorkout) return 'Here is the proposed workout. You can save it or ask for a change.';
    return message;
  };

  try {
    const model = getModelClient();
    const training = await loadWorkoutBuildContext(actingUser);
    const context: Record<string, unknown> = {
      savedGoal: training.model.goals?.text ?? null,
      training: {
        recentTraining: training.model.recentTraining,
        allowedLoad: training.model.allowedLoad,
        thresholdPaceSecondsPer500m: training.load.thresholdPaceSecondsPer500m ?? null,
      },
    };
    if (body.intent === 'plan') {
      context.currentPlan = planForModel(await readPlanForCoach(actingUser));
    } else if (body.intent === 'workout') {
      context.currentProposedWorkout = await readProposedWorkoutForCoach(actingUser);
    }
    const tools = coachingTools(body.intent);
    const system = coachingSystem(body.intent, safeContext(context) as Record<string, unknown>);

    // Bedrock conversations start with a user message. The screen's opening greeting is not needed.
    const messages: ModelChatMessage[] = body.messages
      .filter((message) => message.text.trim())
      .map((message) => ({ role: message.role, text: message.text }));
    const toolSize = estimateTokens(JSON.stringify(tools));
    const size = () => estimateTokens(system) + toolSize + estimateTokens(JSON.stringify(messages));
    while (messages.length > 1 && size() > CHAT_LIMITS.maxInputTokens) messages.shift();
    while (messages.length > 1 && messages[0].role === 'assistant') messages.shift();
    if (!messages.length || messages[0].role !== 'user') {
      messages.unshift({ role: 'user', text: 'Start of conversation.' });
    }

    text = interrupted('The coach could not finish this reply. Please try again.');
    for (let step = 0; step < CHAT_LIMITS.maxSteps; step++) {
      const remaining = CHAT_LIMITS.timeoutMs - (Date.now() - started);
      if (remaining <= 0) {
        const error = new Error('Coaching chat timed out');
        error.name = 'TimeoutError';
        throw error;
      }
      steps += 1;
      const reply: ModelChatReply = await withDeadline(
        async (signal) =>
          model.completeChat
            ? model.completeChat({
                system,
                messages,
                tools,
                maxTokens: CHAT_LIMITS.maxOutputTokens,
                signal,
              })
            : { ...(await model.complete({ system, user: JSON.stringify(messages) })), toolCalls: [] },
        remaining
      );
      usedIn += reply.inputTokens;
      usedOut += reply.outputTokens;
      const replyText = visibleText(reply.text);

      if (reply.stopReason === 'max_tokens') {
        // A truncated response may contain an incomplete workout or plan. Do not store it.
        if (reply.toolCalls.length) {
          messages.push({ role: 'assistant', text: '', toolCalls: reply.toolCalls });
          for (const call of reply.toolCalls) {
            messages.push({
              role: 'tool',
              toolCallId: call.id,
              name: call.name,
              result: {
                error:
                  'Your response exceeded the output limit and was not applied. Send a more compact response, using repeated groups for repeated workouts.',
              },
            });
          }
        } else {
          messages.push({
            role: 'user',
            text: 'Your previous response exceeded the output limit and was not applied. Please send a shorter response.',
          });
        }
        continue;
      }

      if (!reply.toolCalls.length) {
        if (replyText) {
          text = replyText;
          outcome = 'ok';
          break;
        }
        if (proposedPlan || proposedWorkout) {
          text = interrupted(text);
          outcome = 'ok';
          break;
        }
        messages.push({
          role: 'user',
          text: 'Your previous response was empty. Please reply to the athlete or use a tool.',
        });
        continue;
      }

      messages.push({ role: 'assistant', text: replyText, toolCalls: reply.toolCalls });
      for (const call of reply.toolCalls) {
        let result: unknown;
        try {
          if (!tools.some((tool) => tool.name === call.name)) {
            throw invalidTool(call.name);
          }
          const input = decode(call.input);
          if (call.name === 'ask_question') {
            const asked = parseChatQuestion(input);
            if (!asked) throw new AccountError(400, 'invalid_request', 'ask_question needs a non-empty prompt.');
            question = asked;
            result = { shown: true };
          } else if (call.name === 'write_plan') {
            proposedPlan = await proposePlan(actingUser, input, training.load.thresholdPaceSecondsPer500m ?? null);
            result = { status: 'proposed', waitingFor: 'The athlete to tap Accept plan.', ...planForModel(proposedPlan) };
          } else if (call.name === 'read_plan') {
            result = { plan: planForModel(await readPlanForCoach(actingUser)) };
          } else if (call.name === 'write_workouts') {
            proposedWorkout = await proposeWorkout(actingUser, workoutInput(input));
            result = {
              status: 'proposed',
              waitingFor: 'The athlete to tap Save.',
              name: proposedWorkout.name,
              totalMinutes: minutes(proposedWorkout.workout),
              blocks: proposedWorkout.workout.blocks,
            };
          } else {
            // The coach filters individual private values below, keeping the remaining data.
            result = await callMcpTool(actingUser, call.name, record(input), false);
            if (call.name === 'read_workouts') result = compactWorkouts(result);
          }
          if (containsPrivateData(result)) {
            result = safeContext(result) ?? { error: 'The tool result included private data.' };
          }
        } catch (e) {
          console.log(
            JSON.stringify({
              event: 'ai_chat_tool_error',
              intent: body.intent,
              tool: call.name,
              errorName: e instanceof Error ? e.name : 'unknown',
              ...(e instanceof AccountError ? { code: e.code } : {}),
            })
          );
          result = { error: e instanceof AccountError ? e.message : 'The tool could not run.' };
        }
        messages.push({ role: 'tool', toolCallId: call.id, name: call.name, result });
      }
      if (question) {
        text = replyText || question.prompt;
        outcome = 'ok';
        break;
      }
    }
    if (outcome !== 'ok') {
      // The model used every step without a final reply.
      outcome = proposedPlan || proposedWorkout ? 'ok' : 'incomplete';
      text = interrupted('The coach could not finish this reply. Please try again.');
    }
  } catch (error) {
    text = interrupted('AI is unavailable right now');
    outcome = 'unavailable';
    errorName = error instanceof Error ? error.name : 'unknown';
    errorMessage = error instanceof Error ? error.message.slice(0, 240) : 'unknown';
  } finally {
    const actual =
      outcome === 'unavailable' ? Math.max(reserved, costMicros(modelId, usedIn, usedOut)) : costMicros(modelId, usedIn, usedOut);
    await settleCall(userId, reserved, actual);
    credentials.delete(credential);
    logAi({
      feature: 'coaching_chat',
      model: modelId,
      inputTokens: usedIn,
      outputTokens: usedOut,
      costMicros: actual,
      durationMs: Date.now() - started,
      result: outcome,
      intent: body.intent,
      steps,
      ...(outcome === 'unavailable' ? { errorName, errorMessage } : {}),
    });
  }

  return { text, savedWorkoutIds, question, proposedPlan, proposedWorkout };
}

function invalidTool(name: string): AccountError {
  return new AccountError(400, 'invalid_request', `The tool ${name} is not available in this chat.`);
}
