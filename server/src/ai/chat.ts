import { randomBytes } from 'crypto';
import { z } from 'zod';
import { AccountError } from '../account/errors';
import { getAccountStore } from '../account/store';
import { callMcpTool, MCP_TOOLS } from '../mcp/tools';
import { getAiConfig, isAiConfigured } from './config';
import { AI_LIMITS, estimateTokens } from './limits';
import {
  ASK_QUESTION_TOOL,
  fallbackQuestion,
  needsClarification,
  parseChatQuestion,
  type ChatQuestion,
} from './chatQuestion';
import { getModelClient, type ModelChatMessage, type ModelTool } from './model';
import { costMicros } from './prices';
import { assertNoPrivateData } from './privacy';
import { reserveCall, settleCall } from './spend';

const MAX_STEPS = 6;
const credentials = new Map<string, { userId: string; expiresAt: number }>();

export const chatBody = z.strictObject({
  intent: z.enum(['goal', 'workout']),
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

const SYSTEM = `You are the PaddleERG coach. Help the athlete write a free-form goal or build a workout.
Use the tools to read activity, profile, goals, bands, load and workouts, and to save a goal or a workout.
Code sets every pace, name, ID and total. Do not set a heart rate, pace, or any other training number.
Do not mention names, emails, account IDs, birth year, Strava, devices, or second-by-second data.
A saved workout is stored in the account library. Starting a workout stays a separate tap.
If the athlete's latest message is vague or too short, do not save a goal or workout yet.
Ask one clarifying question with ask_question. Prefer 3 to 5 multiple-choice answers.
Ask a free-form question only when multiple choice cannot work, such as a race name or an injury detail.
When the athlete answers a question, continue from that answer.`;

const CHAT_TOOLS: ModelTool[] = [...MCP_TOOLS, ASK_QUESTION_TOOL];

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

  const opening =
    body.intent === 'goal'
      ? 'The athlete opened this chat to set a goal.'
      : 'The athlete opened this chat to create a workout.';
  const messages: ModelChatMessage[] = [
    { role: 'user', text: opening },
    ...body.messages.map((message) =>
      message.role === 'user'
        ? ({ role: 'user', text: message.text } as const)
        : ({ role: 'assistant', text: message.text } as const)
    ),
  ];
  try {
    assertNoPrivateData(messages);
  } catch {
    throw new AccountError(400, 'invalid_request', 'The request is not valid');
  }
  const inputTokensEstimate = estimateTokens(SYSTEM) + estimateTokens(JSON.stringify(messages));
  if (inputTokensEstimate > AI_LIMITS.maxInputTokens) {
    throw new AccountError(400, 'invalid_request', 'The request is too large');
  }

  const { modelId } = getAiConfig();
  const reserved = await reserveCall(userId, modelId);
  const started = Date.now();
  let usedIn = 0;
  let usedOut = 0;
  let text = 'AI is unavailable right now';
  let outcome = 'unavailable';
  let question: ChatQuestion | null = null;
  let errorName = '';
  let errorMessage = '';
  const savedWorkoutIds: string[] = [];
  const model = getModelClient();
  const clarify = needsClarification(body.messages);

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const reply = model.completeChat
        ? await model.completeChat({ system: SYSTEM, messages, tools: CHAT_TOOLS })
        : { ...(await model.complete({ system: SYSTEM, user: JSON.stringify(messages) })), toolCalls: [] };
      usedIn += reply.inputTokens;
      usedOut += reply.outputTokens;
      const asked = reply.toolCalls
        .filter((call) => call.name === 'ask_question')
        .map((call) => parseChatQuestion(call.input))
        .find((item): item is ChatQuestion => item != null);
      if (asked) {
        question = asked;
        text = reply.text.trim() || asked.prompt;
        outcome = 'ok';
        break;
      }
      if (!reply.toolCalls.length) {
        text = reply.text.trim() || 'Done.';
        if (clarify && !savedWorkoutIds.length) {
          question = fallbackQuestion(body.intent);
          text = question.prompt;
        }
        outcome = 'ok';
        break;
      }
      messages.push({ role: 'assistant', text: reply.text, toolCalls: reply.toolCalls });
      for (const call of reply.toolCalls) {
        let result: unknown;
        if (clarify && (call.name === 'write_goals' || call.name === 'write_workouts')) {
          question = fallbackQuestion(body.intent);
          text = question.prompt;
          outcome = 'ok';
          break;
        }
        try {
          result = await callMcpTool(actingUser, call.name, call.input);
        } catch (e) {
          result = { error: e instanceof AccountError ? e.message : 'The tool could not run' };
        }
        if (
          call.name === 'write_workouts' &&
          result &&
          typeof result === 'object' &&
          'id' in result &&
          typeof (result as { id: unknown }).id === 'string'
        ) {
          savedWorkoutIds.push((result as { id: string }).id);
        }
        messages.push({ role: 'tool', toolCallId: call.id, name: call.name, result });
      }
      if (question) break;
      if (step === MAX_STEPS - 1) {
        text = 'I saved what I could. Ask if you want to change the goal or the workout.';
        outcome = 'ok';
      }
    }
  } catch (error) {
    text = 'AI is unavailable right now';
    outcome = 'unavailable';
    errorName = error instanceof Error ? error.name : 'unknown';
    errorMessage = error instanceof Error ? error.message.slice(0, 240) : 'unknown';
  } finally {
    const actual = outcome === 'unavailable' ? reserved : costMicros(modelId, usedIn, usedOut);
    await settleCall(userId, reserved, actual);
    credentials.delete(credential);
    logAi({
      feature: 'coaching_chat',
      model: modelId,
      inputTokens: usedIn,
      outputTokens: usedOut,
      costMicros: outcome === 'unavailable' ? reserved : costMicros(modelId, usedIn, usedOut),
      durationMs: Date.now() - started,
      result: outcome,
      ...(outcome === 'unavailable' ? { errorName, errorMessage } : {}),
    });
  }

  return { text, savedWorkoutIds, question };
}
