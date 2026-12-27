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
  planNeedsClarification,
  workoutNeedsClarification,
  type ChatIntent,
  type ChatQuestion,
} from './chatQuestion';
import { readPlanForCoach, writeProposedPlan, type PlanView } from './plan';
import { proposeWorkout, type ProposedWorkoutView } from './proposedWorkout';
import { getModelClient, type ModelChatMessage, type ModelTool } from './model';
import { costMicros } from './prices';
import { assertNoPrivateData } from './privacy';
import { reserveCall, settleCall } from './spend';

const MAX_STEPS = 6;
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

const SYSTEM = `You are the PaddleERG coach. Help the athlete write a free-form goal or build a workout.
Use the tools to read activity, profile, goals, bands, load and workouts, and to save a goal or a workout.
Code sets every pace, name, ID and total. Do not set a heart rate, pace, or any other training number.
Do not mention names, emails, account IDs, birth year, Strava, devices, or second-by-second data.
A saved workout is stored in the account library. Starting a workout stays a separate tap.
If the athlete's latest message is vague or too short, do not save a goal or workout yet.
Ask one clarifying question with ask_question. Prefer 3 to 5 multiple-choice answers.
Ask a free-form question only when multiple choice cannot work, such as a race name or an injury detail.
When the athlete answers a question, continue from that answer.`;

const WORKOUT_SYSTEM = `You are the PaddleERG coach. Help the athlete build one workout.
Use the tools to read activity, profile, goals, bands, load and workouts, then call write_workouts with one AI draft.
Code sets every pace, name, ID and total. Do not set a heart rate, pace, or any other training number.
write_workouts proposes the workout. It is not saved to the library until the athlete taps Save.
Do not say the workout is saved. After write_workouts, tell the athlete they can save it or ask for a change.
If the session is vague, too short, or intervals are missing a rest length, do not write a workout yet.
Ask one clarifying question with ask_question. Prefer 3 to 5 multiple-choice answers.
Ask a free-form question only when multiple choice cannot work, such as a race name or an injury detail.
When the athlete answers a question, continue from that answer.
Do not mention names, emails, account IDs, birth year, Strava, devices, or second-by-second data.`;

const PLAN_SYSTEM = `You are the PaddleERG coach. Help the athlete create a workout plan from a goal.
Start from the goal in their own words. Read activity, profile, goals, bands, load and any saved plan.
A plan is incomplete until the goal, a timeframe, and how many days a week they can train are clear.
If anything needed is missing, do not write a plan, a goal, or a workout. Ask one clarifying question with ask_question.
Prefer 3 to 5 multiple-choice answers. Use free text only when choices cannot capture the answer.
When the goal is clear, call write_plan with the goal, weeks, daysPerWeek, and one AI draft per session.
Each draft uses effort easy, steady, threshold, hard or rest, and endsBy time or distance. Do not set paces.
Code sets every pace from the current threshold, using the middle of the matching pace band.
The first session must fit today's allowed load. Later sessions can build toward the goal.
Do not mention names, emails, account IDs, birth year, Strava, devices, or second-by-second data.
After write_plan, tell the athlete to accept the plan. Do not say the plan is saved until they accept.`;

const WRITE_PLAN_TOOL: ModelTool = {
  name: 'write_plan',
  description:
    'Propose a workout plan from a clear goal. Code converts each draft, sets paces, and waits for the athlete to accept.',
  inputSchema: {
    type: 'object',
    properties: {
      goal: { type: 'string' },
      weeks: { type: 'number' },
      daysPerWeek: { type: 'number' },
      sessions: {
        type: 'array',
        items: {
          type: 'object',
          properties: { draft: { type: 'object' } },
          required: ['draft'],
        },
      },
    },
    required: ['goal', 'sessions'],
    additionalProperties: false,
  },
};

const CHAT_TOOLS: ModelTool[] = [...MCP_TOOLS, ASK_QUESTION_TOOL];
const READ_PLAN_TOOL: ModelTool = {
  name: 'read_plan',
  description: 'The saved or proposed workout plan, including drafts. Code owns the paces.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};

const PLAN_TOOLS: ModelTool[] = [
  ...CHAT_TOOLS.filter((tool) => tool.name !== 'write_goals' && tool.name !== 'write_workouts'),
  READ_PLAN_TOOL,
  WRITE_PLAN_TOOL,
];
const WORKOUT_TOOLS: ModelTool[] = CHAT_TOOLS.map((tool) =>
  tool.name === 'write_workouts'
    ? {
        ...tool,
        description:
          'Propose a library workout from an AI draft. Code sets paces and names. The workout is saved only after the athlete taps Save.',
      }
    : tool
);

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
      : body.intent === 'plan'
        ? 'The athlete opened this chat to create a plan from a goal.'
        : 'The athlete opened this chat to create a workout.';
  const system = body.intent === 'plan' ? PLAN_SYSTEM : body.intent === 'workout' ? WORKOUT_SYSTEM : SYSTEM;
  const tools = body.intent === 'plan' ? PLAN_TOOLS : body.intent === 'workout' ? WORKOUT_TOOLS : CHAT_TOOLS;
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
  const inputTokensEstimate = estimateTokens(system) + estimateTokens(JSON.stringify(messages));
  if (inputTokensEstimate > AI_LIMITS.maxInputTokens) {
    throw new AccountError(400, 'invalid_request', 'The request is too large');
  }

  if (body.intent === 'plan' && planNeedsClarification(body.messages)) {
    credentials.delete(credential);
    const asked = fallbackQuestion('plan', body.messages);
    return {
      text: asked.prompt,
      savedWorkoutIds: [],
      question: asked,
      proposedPlan: null,
      proposedWorkout: null,
    };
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
  let proposedPlan: PlanView | null = null;
  let proposedWorkout: ProposedWorkoutView | null = null;
  const model = getModelClient();
  const clarify =
    body.intent === 'plan'
      ? planNeedsClarification(body.messages)
      : body.intent === 'workout'
        ? workoutNeedsClarification(body.messages)
        : needsClarification(body.messages);
  const intent: ChatIntent = body.intent;

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const reply = model.completeChat
        ? await model.completeChat({ system, messages, tools })
        : { ...(await model.complete({ system, user: JSON.stringify(messages) })), toolCalls: [] };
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
        if (clarify && !savedWorkoutIds.length && !proposedPlan && !proposedWorkout) {
          question = fallbackQuestion(intent, body.messages);
          text = question.prompt;
        }
        outcome = 'ok';
        break;
      }
      messages.push({ role: 'assistant', text: reply.text, toolCalls: reply.toolCalls });
      for (const call of reply.toolCalls) {
        let result: unknown;
        if (
          clarify &&
          (call.name === 'write_goals' || call.name === 'write_workouts' || call.name === 'write_plan')
        ) {
          question = fallbackQuestion(intent, body.messages);
          text = question.prompt;
          outcome = 'ok';
          break;
        }
        try {
          result =
            body.intent === 'plan' && (call.name === 'write_goals' || call.name === 'write_workouts')
              ? { error: 'This chat proposes a plan. Call write_plan when the goal is clear.' }
              : call.name === 'write_plan'
                ? await writeProposedPlan(actingUser, call.input)
                : call.name === 'read_plan'
                  ? await readPlanForCoach(actingUser)
                  : body.intent === 'workout' && call.name === 'write_workouts'
                    ? await proposeWorkout(actingUser, call.input)
                    : await callMcpTool(actingUser, call.name, call.input);
        } catch (e) {
          result = { error: e instanceof AccountError ? e.message : 'The tool could not run' };
        }
        if (call.name === 'write_plan' && result && typeof result === 'object' && 'sessions' in result) {
          proposedPlan = result as PlanView;
        }
        if (
          body.intent === 'workout' &&
          call.name === 'write_workouts' &&
          result &&
          typeof result === 'object' &&
          'workout' in result &&
          !('error' in result)
        ) {
          proposedWorkout = result as ProposedWorkoutView;
        }
        if (
          body.intent !== 'workout' &&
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
      if (proposedWorkout) {
        text =
          reply.text.trim() ||
          'Here is a workout. Save it to add it to your library, or ask for a change.';
        outcome = 'ok';
        break;
      }
      if (proposedPlan) {
        text =
          reply.text.trim() ||
          'Here is a plan of workouts. Accept the plan to put it on Home.';
        outcome = 'ok';
        break;
      }
      if (step === MAX_STEPS - 1) {
        if (intent === 'workout' || (intent === 'plan' && clarify)) {
          question = fallbackQuestion(intent, body.messages);
          text = question.prompt;
        } else if (intent === 'plan') {
          text =
            'I could not propose a plan yet. Send the goal again, with how long you have and how many days a week you can train.';
        } else {
          text = 'I saved what I could. Ask if you want to change the goal or the workout.';
        }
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

  return { text, savedWorkoutIds, question, proposedPlan, proposedWorkout };
}
