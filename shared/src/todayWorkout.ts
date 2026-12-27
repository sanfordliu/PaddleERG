/**
 * Picks today's workout in code: drop unsuitable ones, then rank the rest.
 * The model may only choose among the top five. Names never go to the model.
 */

import { builtInWorkout, BUILT_IN_WORKOUTS, type BuiltInWorkout } from './builtInWorkouts';
import { expandWorkout, type StructuredWorkout } from './format';
import {
  checkLoadLimits,
  loadWorkoutTotals,
  workoutIntensity,
  type Feeling,
  type LoadContext,
  type OtherTraining,
  type WorkoutIntensity,
} from './loadLimits';

export const TODAY_LABELS = ['A', 'B', 'C', 'D', 'E'] as const;
export type TodayLabel = (typeof TODAY_LABELS)[number];
export const TODAY_SHORTLIST = 5;
export const TODAY_PICK_TIMEOUT_MS = 15_000;

export interface TodayGoals {
  goal: string | null;
  minutesPerSession: number | null;
  daysPerWeek: number | null;
  likedWorkouts: string | null;
  dislikedWorkouts: string | null;
}

export interface TodayRecentSession {
  startedAt: number;
  activeSeconds: number;
  hard: boolean;
}

export interface TodayCandidateInput {
  workout: StructuredWorkout;
  intensity?: WorkoutIntensity;
}

export interface RankedTodayWorkout {
  workout: StructuredWorkout;
  intensity: WorkoutIntensity;
  seconds: number | null;
  paddleMeters: number | null;
  score: number;
  reason: string;
}

export interface TodayShortlist {
  restOnly: boolean;
  medicalHelp: boolean;
  message: string | null;
  ranked: RankedTodayWorkout[];
}

export interface TodayChoiceContext extends LoadContext {
  feeling: Feeling;
  otherTraining: OtherTraining;
  goals?: TodayGoals | null;
  recentSessions?: readonly TodayRecentSession[];
}

const RANK: Record<Exclude<WorkoutIntensity, 'unknown'>, number> = {
  easy: 0,
  steady: 1,
  threshold: 2,
  hard: 3,
};

export function hasManualStep(workout: Pick<StructuredWorkout, 'blocks' | 'skipLastRest'>): boolean {
  return expandWorkout(workout).some((step) => step.end.type === 'manual');
}

export function hasStrokeStep(workout: Pick<StructuredWorkout, 'blocks' | 'skipLastRest'>): boolean {
  return expandWorkout(workout).some((step) => step.end.type === 'strokes');
}

export function usualStrokeRateSpm(
  rates: readonly (number | null | undefined)[]
): number | null {
  const values = rates.filter((rate): rate is number => rate != null && rate >= 5 && rate <= 200);
  if (values.length === 0) return null;
  return Math.round((values.reduce((sum, rate) => sum + rate, 0) / values.length) * 10) / 10;
}

export function declaredTodayIntensity(
  workout: StructuredWorkout,
  thresholdPaceSecondsPer500m?: number | null
): WorkoutIntensity | undefined {
  const builtIn = builtInWorkout(workout.id);
  if (builtIn) return builtIn.intensity;
  const same = BUILT_IN_WORKOUTS.find(
    (entry) =>
      entry.workout.skipLastRest === workout.skipLastRest &&
      JSON.stringify(entry.workout.blocks) === JSON.stringify(workout.blocks)
  );
  if (same) return same.intensity;
  const read = workoutIntensity(workout, thresholdPaceSecondsPer500m);
  return read === 'unknown' ? undefined : read;
}

function tokens(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 4);
}

function structureText(workout: StructuredWorkout): string {
  return expandWorkout(workout)
    .map((step) => {
      const length =
        step.end.type === 'time'
          ? `${step.end.seconds}s`
          : step.end.type === 'distance'
            ? `${step.end.meters}m`
            : step.end.type === 'strokes'
              ? `${step.end.count} strokes`
              : 'open';
      return `${step.kind} ${length}`;
    })
    .join(' ');
}

function matchesWords(haystack: string, words: string[]): boolean {
  return words.some((word) => haystack.includes(word));
}

function lastSession(
  recent: readonly TodayRecentSession[] | undefined,
  now: number
): TodayRecentSession | null {
  if (!recent?.length) return null;
  return recent.reduce((latest, session) =>
    session.startedAt > latest.startedAt && session.startedAt <= now ? session : latest
  );
}

function codeReason(
  ranked: Omit<RankedTodayWorkout, 'score' | 'reason'>,
  context: TodayChoiceContext
): string {
  const minutes = ranked.seconds != null ? Math.round(ranked.seconds / 60) : null;
  const goalMinutes = context.goals?.minutesPerSession;
  if (context.feeling === 'tired' || context.feeling === 'sore') {
    return 'An easy session fits how you feel today.';
  }
  if (context.otherTraining === 'hard') {
    return 'This stays easy or steady after other hard training.';
  }
  if (goalMinutes != null && minutes != null && Math.abs(minutes - goalMinutes) <= 8) {
    return `This is close to the ${goalMinutes} minutes you usually have.`;
  }
  if (ranked.intensity === 'easy') return 'An easy session fits today’s load.';
  if (ranked.intensity === 'steady') return 'A steady session fits today’s load and recent training.';
  return 'This session fits today’s load, recent training and your goal.';
}

function scoreCandidate(
  ranked: Omit<RankedTodayWorkout, 'score' | 'reason'>,
  context: TodayChoiceContext
): number {
  let score = 50;
  const minutes = ranked.seconds != null ? ranked.seconds / 60 : null;
  const goalMinutes = context.goals?.minutesPerSession ?? null;
  if (minutes != null && goalMinutes != null) {
    score += Math.max(0, 24 - Math.abs(minutes - goalMinutes));
  } else if (minutes != null) {
    const recent = context.recentSessions ?? [];
    if (recent.length) {
      const average = recent.reduce((sum, session) => sum + session.activeSeconds, 0) / recent.length / 60;
      score += Math.max(0, 16 - Math.abs(minutes - average));
    }
  }

  const intensity = ranked.intensity === 'unknown' ? 'steady' : ranked.intensity;
  const last = lastSession(context.recentSessions, context.now);
  if (last?.hard && RANK[intensity] >= RANK.threshold) score -= 20;
  if (last && !last.hard && context.feeling === 'good' && intensity === 'steady') score += 6;
  if (context.otherTraining !== 'none' && RANK[intensity] >= RANK.threshold) score -= 16;
  if (context.otherTraining !== 'none' && intensity === 'easy') score += 8;
  if ((context.feeling === 'tired' || context.feeling === 'sore') && intensity === 'easy') score += 10;

  const haystack = `${structureText(ranked.workout)} ${intensity}`;
  if (matchesWords(haystack, tokens(context.goals?.likedWorkouts))) score += 8;
  if (matchesWords(haystack, tokens(context.goals?.dislikedWorkouts))) score -= 12;

  const goal = context.goals?.goal?.toLowerCase() ?? '';
  if (/\b(race|5 ?k|10 ?k|fast|speed)\b/.test(goal) && intensity === 'threshold') score += 6;
  if (/\b(easy|base|endurance|consistent)\b/.test(goal) && intensity === 'easy') score += 4;

  return score;
}

export function rankTodayWorkout(
  entry: TodayCandidateInput,
  context: TodayChoiceContext
): RankedTodayWorkout | null {
  if (hasManualStep(entry.workout)) return null;
  if (hasStrokeStep(entry.workout) && (context.usualStrokeRateSpm == null || context.usualStrokeRateSpm <= 0)) {
    return null;
  }
  const declared = entry.intensity ?? declaredTodayIntensity(entry.workout, context.thresholdPaceSecondsPer500m);
  const load = checkLoadLimits(entry.workout, { ...context, intensity: declared });
  if (!load.ok) return null;
  const totals = loadWorkoutTotals(entry.workout, context);
  if (totals.seconds == null) return null;
  const base = {
    workout: entry.workout,
    intensity: load.intensity,
    seconds: totals.seconds,
    paddleMeters: totals.paddleMeters,
  };
  return { ...base, score: scoreCandidate(base, context), reason: codeReason(base, context) };
}

/** Saved workouts plus built-ins, minus unsuitable ones, ranked for today. */
export function chooseTodayWorkouts(
  saved: readonly TodayCandidateInput[],
  context: TodayChoiceContext,
  builtIns: readonly BuiltInWorkout[] = BUILT_IN_WORKOUTS
): TodayShortlist {
  const probe = checkLoadLimits(
    builtIns[0]?.workout ?? saved[0]?.workout ?? {
      blocks: [{ repeat: 1, steps: [{ kind: 'paddle', end: { type: 'time', seconds: 60 }, target: null }] }],
      skipLastRest: true,
    },
    { ...context, intensity: 'easy' }
  );
  if (probe.restOnly) {
    return {
      restOnly: true,
      medicalHelp: probe.medicalHelp,
      message: probe.message,
      ranked: [],
    };
  }

  const seen = new Set<string>();
  const pool: TodayCandidateInput[] = [];
  for (const entry of saved) {
    if (seen.has(entry.workout.id)) continue;
    seen.add(entry.workout.id);
    pool.push(entry);
  }
  for (const entry of builtIns) {
    if (seen.has(entry.workout.id)) continue;
    seen.add(entry.workout.id);
    pool.push({ workout: entry.workout, intensity: entry.intensity });
  }

  const ranked = pool
    .map((entry) => rankTodayWorkout(entry, context))
    .filter((entry): entry is RankedTodayWorkout => entry != null)
    .sort((a, b) => b.score - a.score || (a.seconds ?? 0) - (b.seconds ?? 0) || a.workout.id.localeCompare(b.workout.id));

  return {
    restOnly: ranked.length === 0,
    medicalHelp: false,
    message: ranked.length === 0 ? 'No saved or built-in workout fits today’s load. Rest today.' : null,
    ranked,
  };
}

export function todayShortlist(ranked: readonly RankedTodayWorkout[]): RankedTodayWorkout[] {
  return ranked.slice(0, TODAY_SHORTLIST);
}

export function labelTodayShortlist(
  ranked: readonly RankedTodayWorkout[]
): { label: TodayLabel; entry: RankedTodayWorkout }[] {
  return todayShortlist(ranked).map((entry, index) => ({
    label: TODAY_LABELS[index],
    entry,
  }));
}

/** Structure the model may see. Workout names and IDs stay out. */
export function todayCandidateForModel(
  label: TodayLabel,
  entry: RankedTodayWorkout,
  thresholdPaceSecondsPer500m?: number | null
) {
  return {
    label,
    intensity: entry.intensity,
    minutes: entry.seconds != null ? Math.round(entry.seconds / 60) : null,
    paddleMeters: entry.paddleMeters,
    steps: expandWorkout(entry.workout).map((step) => ({
      kind: step.kind,
      endsBy: step.end.type === 'manual' ? 'manual' : step.end.type,
      amount:
        step.end.type === 'time'
          ? step.end.seconds
          : step.end.type === 'distance'
            ? step.end.meters
            : step.end.type === 'strokes'
              ? step.end.count
              : null,
      effort:
        step.kind === 'rest'
          ? 'rest'
          : step.target?.type === 'pace' && thresholdPaceSecondsPer500m
            ? workoutIntensity(
                { blocks: [{ repeat: 1, steps: [step] }], skipLastRest: true },
                thresholdPaceSecondsPer500m
              )
            : entry.intensity,
    })),
  };
}

export function builtInTodayFallback(
  context: TodayChoiceContext
): RankedTodayWorkout | null {
  const easy = BUILT_IN_WORKOUTS.filter((entry) => entry.intensity === 'easy');
  for (const entry of [...easy, ...BUILT_IN_WORKOUTS]) {
    const ranked = rankTodayWorkout({ workout: entry.workout, intensity: entry.intensity }, context);
    if (ranked) return ranked;
  }
  return null;
}
