import {
  MEDICAL_HELP_MESSAGE,
  TODAY_PICK_TIMEOUT_MS,
  builtInTodayFallback,
  builtInWorkout,
  declaredTodayIntensity,
  labelTodayShortlist,
  rankTodayWorkout,
  parseWorkout,
  todayCandidateForModel,
  type OtherTraining,
  type RankedTodayWorkout,
  type StructuredWorkout,
  type TodayLabel,
} from '@paddleerg/shared';
import { AccountError } from '../account/errors';
import { getAccountStore } from '../account/store';
import { getAiConfig, isAiConfigured } from './config';
import { AI_LIMITS, estimateTokens } from './limits';
import { getModelClient } from './model';
import { costMicros } from './prices';
import { assertNoPrivateData } from './privacy';
import { reserveCall, settleCall } from './spend';
import { loadWorkoutBuildContext, type WorkoutBuildContext } from './workoutContext';
import { parseTodayPick } from './todayParse';
import { todayPrompt, todayRepairPrompt, type TodayModelContext } from './todayPrompt';
import type { ChooseTodayBody } from './todaySchema';

export interface TodayChoiceResult {
  restOnly: boolean;
  medicalHelp: boolean;
  workout: StructuredWorkout | null;
  label: TodayLabel | null;
  reason: string | null;
  source: 'ai' | 'code' | 'built-in' | 'rest';
  fallback: boolean;
  notice: string | null;
  shortlist: { label: TodayLabel; workout: StructuredWorkout; reason: string }[];
}

function logAi(fields: Record<string, unknown>) {
  console.log(JSON.stringify({ event: 'ai_call', ...fields }));
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Model timed out')), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

async function invoke(system: string, user: string, budgetMs: number) {
  const model = getModelClient();
  const started = Date.now();
  let lastError: unknown;
  for (let attempt = 0; attempt < AI_LIMITS.attempts; attempt++) {
    const left = budgetMs - (Date.now() - started);
    if (left <= 0) break;
    try {
      return await withTimeout(model.complete({ system, user }), left);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Model failed');
}

function storedWorkout(data: unknown): StructuredWorkout | null {
  const wrapped =
    data && typeof data === 'object' && 'workout' in data
      ? (data as { workout?: unknown }).workout
      : data;
  const parsed = parseWorkout(wrapped);
  return parsed.ok ? parsed.workout : null;
}

async function loadOwnedWorkouts(userId: string, ids: readonly string[]): Promise<StructuredWorkout[]> {
  const store = getAccountStore();
  const found: StructuredWorkout[] = [];
  for (const id of ids) {
    const builtIn = builtInWorkout(id);
    if (builtIn) {
      found.push(builtIn.workout);
      continue;
    }
    const doc = await store.getJsonDocument(userId, `LIBRARY#${id}`);
    const workout = storedWorkout(doc?.data);
    if (workout && workout.id === id) found.push(workout);
  }
  return found;
}

function todayContext(build: WorkoutBuildContext, input: ChooseTodayBody) {
  return {
    ...build.load,
    feeling: input.feeling,
    otherTraining: input.otherTraining as OtherTraining,
    goals: build.model.goals
      ? {
          goal: build.model.goals.goal,
          minutesPerSession: build.model.goals.minutesPerSession,
          daysPerWeek: build.model.goals.daysPerWeek,
          likedWorkouts: build.model.goals.likedWorkouts,
          dislikedWorkouts: build.model.goals.dislikedWorkouts,
        }
      : null,
    recentSessions: build.load.history.map((session) => ({
      startedAt: session.startedAt,
      activeSeconds: session.activeSeconds,
      hard: session.hard,
    })),
  };
}

function asShortlist(ranked: RankedTodayWorkout[]) {
  return labelTodayShortlist(ranked).map(({ label, entry }) => ({
    label,
    workout: entry.workout,
    reason: entry.reason,
  }));
}

function codeResult(
  ranked: RankedTodayWorkout[],
  notice: string | null,
  fallback: boolean,
  source: TodayChoiceResult['source'] = 'code'
): TodayChoiceResult {
  const top = ranked[0] ?? null;
  return {
    restOnly: top == null,
    medicalHelp: false,
    workout: top?.workout ?? null,
    label: top ? 'A' : null,
    reason: top?.reason ?? 'Rest today.',
    source: top ? source : 'rest',
    fallback,
    notice,
    shortlist: asShortlist(ranked),
  };
}

function restResult(message: string, medicalHelp: boolean): TodayChoiceResult {
  return {
    restOnly: true,
    medicalHelp,
    workout: null,
    label: null,
    reason: message,
    source: 'rest',
    fallback: false,
    notice: null,
    shortlist: [],
  };
}

function modelContext(
  build: WorkoutBuildContext,
  input: ChooseTodayBody,
  ranked: RankedTodayWorkout[]
): TodayModelContext {
  const labeled = labelTodayShortlist(ranked);
  return {
    feeling: input.feeling,
    otherTraining: input.otherTraining,
    goals: build.model.goals,
    bands: build.model.bands,
    ageRange: build.model.ageRange,
    recentTraining: build.model.recentTraining,
    allowedLoad: build.model.allowedLoad,
    candidates: labeled.map(({ label, entry }) =>
      todayCandidateForModel(label, entry, build.load.thresholdPaceSecondsPer500m)
    ),
  };
}

export async function chooseTodayWorkout(
  userId: string,
  input: ChooseTodayBody
): Promise<TodayChoiceResult> {
  if (!isAiConfigured()) {
    throw new AccountError(503, 'ai_off', 'AI is switched off');
  }
  const store = getAccountStore();
  if (!(await store.getAiConsent(userId))) {
    throw new AccountError(403, 'ai_consent', 'Turn on AI first');
  }

  const build = await loadWorkoutBuildContext(userId, input.feeling, Date.now(), input.otherTraining);
  const owned = await loadOwnedWorkouts(userId, input.workoutIds);
  const contextForToday = todayContext(build, input);
  if (input.feeling === 'ill' || input.feeling === 'pain') {
    return restResult('Rest only while you are ill or in pain.', false);
  }
  if (input.feeling === 'chest-pain' || input.feeling === 'fainting' || input.feeling === 'breathless') {
    return restResult(MEDICAL_HELP_MESSAGE, true);
  }

  const ranked = owned
    .map((workout) =>
      rankTodayWorkout(
        {
          workout,
          intensity:
            builtInWorkout(workout.id)?.intensity ??
            declaredTodayIntensity(workout, build.load.thresholdPaceSecondsPer500m),
        },
        contextForToday
      )
    )
    .filter((entry): entry is RankedTodayWorkout => entry != null);

  if (ranked.length === 0) {
    const fallback = builtInTodayFallback(contextForToday);
    if (!fallback) return restResult('No saved or built-in workout fits today’s load. Rest today.', false);
    return codeResult([fallback], 'Those workouts did not pass today’s checks.', true, 'built-in');
  }

  const context = modelContext(build, input, ranked);
  try {
    assertNoPrivateData(context);
  } catch {
    throw new AccountError(400, 'invalid_request', 'The request is not valid');
  }

  const prompt = todayPrompt(context);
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
  let result = codeResult(ranked, 'AI is unavailable right now', true);

  try {
    let reply = await invoke(prompt.system, prompt.user, TODAY_PICK_TIMEOUT_MS);
    usedIn += reply.inputTokens;
    usedOut += reply.outputTokens;
    const allowed = labelTodayShortlist(ranked).map((row) => row.label);
    try {
      const pick = parseTodayPick(reply.text, allowed);
      const chosen = labelTodayShortlist(ranked).find((row) => row.label === pick.label);
      if (!chosen) throw new Error('Label was not in the shortlist');
      result = {
        restOnly: false,
        medicalHelp: false,
        workout: chosen.entry.workout,
        label: pick.label,
        reason: pick.reason,
        source: 'ai',
        fallback: false,
        notice: null,
        shortlist: asShortlist(ranked),
      };
      outcome = 'ok';
    } catch (error) {
      const repair = todayRepairPrompt(
        reply.text,
        error instanceof Error ? error.message : 'invalid'
      );
      reply = await invoke(repair.system, repair.user, Math.max(1_000, TODAY_PICK_TIMEOUT_MS - (Date.now() - started)));
      usedIn += reply.inputTokens;
      usedOut += reply.outputTokens;
      try {
        const pick = parseTodayPick(reply.text, allowed);
        const chosen = labelTodayShortlist(ranked).find((row) => row.label === pick.label);
        if (!chosen) throw new Error('Label was not in the shortlist');
        result = {
          restOnly: false,
          medicalHelp: false,
          workout: chosen.entry.workout,
          label: pick.label,
          reason: pick.reason,
          source: 'ai',
          fallback: false,
          notice: null,
          shortlist: asShortlist(ranked),
        };
        outcome = 'repaired';
      } catch {
        const fallback = builtInTodayFallback(contextForToday);
        result = fallback
          ? {
              ...codeResult([fallback], 'The AI reply did not pass the checks.', true, 'built-in'),
              shortlist: asShortlist(ranked),
            }
          : codeResult(ranked, 'The AI reply did not pass the checks.', true);
        outcome = 'fallback';
      }
    }
    usedIn = Math.min(usedIn, AI_LIMITS.maxInputTokens * AI_LIMITS.attempts);
    usedOut = Math.min(usedOut, AI_LIMITS.maxOutputTokens * AI_LIMITS.attempts);
    actual = costMicros(modelId, usedIn, usedOut);
  } catch {
    result = codeResult(ranked, 'AI is unavailable right now', true);
    outcome = 'unavailable';
    actual = reserved;
  } finally {
    await settleCall(userId, reserved, actual);
    logAi({
      feature: 'today_workout',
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
