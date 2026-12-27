import { randomUUID } from 'crypto';
import {
  BUILT_IN_WORKOUTS,
  checkLoadLimits,
  convertAiDraft,
  type AiWorkoutDraft,
  type StructuredWorkout,
} from '@paddleerg/shared';
import { AccountError } from '../account/errors';
import { getAccountStore } from '../account/store';
import { getAiConfig, isAiConfigured } from './config';
import { AI_LIMITS, estimateTokens } from './limits';
import { getModelClient } from './model';
import { costMicros } from './prices';
import { assertNoPrivateData } from './privacy';
import { reserveCall, settleCall } from './spend';
import {
  builtInOffers,
  intensityForDraft,
  loadWorkoutBuildContext,
  type WorkoutBuildContext,
} from './workoutContext';
import { parseWorkoutDrafts } from './workoutParse';
import { workoutPrompt, workoutRepairPrompt } from './workoutPrompt';
import type { GenerateWorkoutsBody } from './workoutSchema';

export interface GeneratedWorkout {
  workout: StructuredWorkout;
  draft: AiWorkoutDraft;
  why: string;
  source: 'ai' | 'built-in';
  heartRateGuidance: string | null;
  effortLabels: string[];
}

export interface GenerateWorkoutsResult {
  workouts: GeneratedWorkout[];
  fallback: boolean;
  notice: string | null;
}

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

function effortLabels(draft: AiWorkoutDraft): string[] {
  return draft.blocks.flatMap((block) =>
    block.steps.map((step) => {
      const length = step.endsBy === 'time' ? `${step.amount} s` : `${step.amount} m`;
      const repeats = block.repeat > 1 ? `${block.repeat} × ` : '';
      return `${repeats}${length} ${step.effort}`;
    })
  );
}

function heartRateGuidance(context: WorkoutBuildContext, draft: AiWorkoutDraft): string | null {
  const maxHr = context.model.bands.maxHeartRateBpm;
  if (maxHr == null) return null;
  const effort = draft.blocks.flatMap((b) => b.steps).find((s) => s.effort !== 'rest')?.effort;
  if (!effort || effort === 'rest') return null;
  const share =
    effort === 'easy' ? [0.6, 0.7] : effort === 'steady' ? [0.7, 0.8] : effort === 'threshold' ? [0.8, 0.9] : [0.9, 1];
  const low = Math.round(maxHr * share[0]);
  const high = Math.round(maxHr * share[1]);
  return `Heart rate guidance for ${effort}: about ${low}–${high} bpm. The workout itself uses a pace target.`;
}

function convertAndCheck(
  drafts: AiWorkoutDraft[],
  context: WorkoutBuildContext
): { workouts: GeneratedWorkout[]; errors: string[] } {
  const workouts: GeneratedWorkout[] = [];
  const errors: string[] = [];
  drafts.forEach((draft, index) => {
    const converted = convertAiDraft(draft, {
      id: randomUUID(),
      thresholdPaceSecondsPer500m: context.load.thresholdPaceSecondsPer500m,
    });
    if (!converted.ok) {
      errors.push(
        `Workout ${index + 1}: ${converted.errors.map((e) => `${e.path} ${e.message}`).join(' ')}`
      );
      return;
    }
    const load = checkLoadLimits(converted.workout, {
      ...context.load,
      intensity: intensityForDraft(draft, context.load.thresholdPaceSecondsPer500m ?? null),
    });
    if (!load.ok) {
      errors.push(`Workout ${index + 1}: ${load.violations.map((v) => v.message).join(' ')}`);
      return;
    }
    workouts.push({
      workout: converted.workout,
      draft: converted.draft,
      why: converted.draft.why,
      source: 'ai',
      heartRateGuidance: heartRateGuidance(context, converted.draft),
      effortLabels: effortLabels(converted.draft),
    });
  });
  return { workouts, errors };
}

function fallbackWorkouts(context: WorkoutBuildContext, notice: string): GenerateWorkoutsResult {
  const offers = builtInOffers(context.load);
  const chosen = (offers.length ? offers : BUILT_IN_WORKOUTS.filter((e) => e.intensity === 'easy')).slice(
    0,
    3
  );
  return {
    fallback: true,
    notice,
    workouts: chosen.map((entry) => ({
      workout: entry.workout,
      draft: {
        blocks: entry.workout.blocks.map((block) => ({
          repeat: block.repeat,
          steps: block.steps.map((step) => ({
            effort: step.kind === 'rest' ? ('rest' as const) : entry.intensity,
            endsBy: step.end.type === 'distance' ? ('distance' as const) : ('time' as const),
            amount: step.end.type === 'distance' ? step.end.meters : step.end.type === 'time' ? step.end.seconds : 60,
          })),
        })),
        why: 'A built-in workout that fits today’s load.',
      },
      why: 'A built-in workout that fits today’s load.',
      source: 'built-in' as const,
      heartRateGuidance: null,
      effortLabels: [],
    })),
  };
}

export async function generateWorkouts(
  userId: string,
  input: GenerateWorkoutsBody
): Promise<GenerateWorkoutsResult> {
  if (!isAiConfigured()) {
    throw new AccountError(503, 'ai_off', 'AI is switched off');
  }
  const store = getAccountStore();
  if (!(await store.getAiConsent(userId))) {
    throw new AccountError(403, 'ai_consent', 'Turn on AI first');
  }

  const context = await loadWorkoutBuildContext(userId, input.feeling ?? 'good');
  if (context.load.feeling && ['chest-pain', 'fainting', 'breathless'].includes(context.load.feeling)) {
    throw new AccountError(400, 'invalid_request', 'Stop and get medical help');
  }

  try {
    assertNoPrivateData(context.model);
  } catch {
    throw new AccountError(400, 'invalid_request', 'The request is not valid');
  }

  const prompt = workoutPrompt(context.model);
  const inputTokens = estimateTokens(prompt.system) + estimateTokens(prompt.user);
  if (inputTokens > AI_LIMITS.maxInputTokens) {
    throw new AccountError(400, 'invalid_request', 'The request is too large');
  }

  const { modelId } = getAiConfig();
  const reserved = await reserveCall(userId, modelId);
  const started = Date.now();
  let actual = 0;
  let usedIn = 0;
  let usedOut = 0;
  let outcome = 'unavailable';
  let result: GenerateWorkoutsResult = fallbackWorkouts(context, 'AI is unavailable right now');

  try {
    let reply = await invoke(prompt.system, prompt.user);
    usedIn += reply.inputTokens;
    usedOut += reply.outputTokens;
    let drafts: AiWorkoutDraft[] | null = null;
    let errors: string[] = [];
    try {
      drafts = parseWorkoutDrafts(reply.text);
      const checked = convertAndCheck(drafts, context);
      if (checked.workouts.length === drafts.length) {
        result = { workouts: checked.workouts, fallback: false, notice: null };
        outcome = 'ok';
        drafts = null;
      } else {
        errors = checked.errors;
        throw new Error(errors.join(' ') || 'A workout failed a check');
      }
    } catch (error) {
      const repair = workoutRepairPrompt(
        reply.text,
        error instanceof Error ? error.message : 'invalid'
      );
      reply = await invoke(repair.system, repair.user);
      usedIn += reply.inputTokens;
      usedOut += reply.outputTokens;
      try {
        drafts = parseWorkoutDrafts(reply.text);
        const checked = convertAndCheck(drafts, context);
        if (checked.workouts.length > 0) {
          result = {
            workouts: checked.workouts,
            fallback: checked.workouts.length < drafts.length,
            notice:
              checked.workouts.length < drafts.length
                ? 'Some workouts did not pass the checks.'
                : null,
          };
          outcome = 'repaired';
        } else {
          result = fallbackWorkouts(context, 'The generated workouts did not pass the checks.');
          outcome = 'fallback';
        }
      } catch {
        result = fallbackWorkouts(context, 'The generated workouts did not pass the checks.');
        outcome = 'fallback';
      }
    }
    usedIn = Math.min(usedIn, AI_LIMITS.maxInputTokens * AI_LIMITS.attempts);
    usedOut = Math.min(usedOut, AI_LIMITS.maxOutputTokens * AI_LIMITS.attempts);
    actual = costMicros(modelId, usedIn, usedOut);
  } catch {
    result = fallbackWorkouts(context, 'AI is unavailable right now');
    outcome = 'unavailable';
    actual = reserved;
  } finally {
    await settleCall(userId, reserved, actual);
    logAi({
      feature: 'create_workouts',
      model: modelId,
      inputTokens: usedIn,
      outputTokens: usedOut,
      costMicros: actual,
      durationMs: Date.now() - started,
      result: outcome,
    });
  }
  return result;
}
