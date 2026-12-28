/**
 * Load limits enforced in code. They lower risk; they do not make a workout
 * safe for everyone. PaddleERG cannot see training done elsewhere.
 */

import { isBaselineTest } from './baseline';
import { expandWorkout, workoutTotals, type StructuredWorkout } from './format';

export const LOAD_LIMIT_NOTICE =
  'These limits lower risk. They do not make a workout safe for everyone. PaddleERG cannot see training done elsewhere.';

export const MEDICAL_HELP_MESSAGE =
  'Stop and get medical help. Do not start a workout if you have chest pain, fainting or unusual breathlessness.';

/** Best-effort lengths the pace limit compares against, in seconds. */
export const BEST_EFFORT_DURATIONS = [60, 180, 300, 480, 600, 900, 1200, 1800] as const;
export type BestEffortDuration = (typeof BEST_EFFORT_DURATIONS)[number];

export const SESSION_LENGTH_HEADROOM = 1.1;
export const NEW_USER_MAX_SECONDS = 30 * 60;
export const NEW_USER_WORKOUTS = 3;
export const HARD_SESSIONS_IN_7_DAYS = 3;
export const HARD_SESSION_GAP_MS = 48 * 60 * 60 * 1000;
export const WEEKLY_TIME_HEADROOM = 1.2;

const DAY_MS = 86_400_000;
const LOOKBACK_DAYS = 30;
const WEEK_DAYS = 7;
const FOUR_WEEKS_DAYS = 28;

/** Shares of threshold speed, matching the app's pace bands. */
const EASY_TO = 0.9;
const STEADY_TO = 0.96;
const THRESHOLD_TO = 1.02;

export type WorkoutIntensity = 'easy' | 'steady' | 'threshold' | 'hard' | 'unknown';

export type Feeling =
  | 'good'
  | 'tired'
  | 'sore'
  | 'ill'
  | 'pain'
  | 'chest-pain'
  | 'fainting'
  | 'breathless';

export interface LoadHistorySession {
  startedAt: number;
  activeSeconds: number;
  distanceMeters: number | null;
  /** True when the recorded session counted as a hard effort. */
  hard: boolean;
}

export type OtherTraining = 'none' | 'easy' | 'hard';

export interface LoadContext {
  now: number;
  history: readonly LoadHistorySession[];
  /** Fastest average pace for each length, in seconds per 500 m. */
  bestPaceSecondsPer500m?: Partial<Record<BestEffortDuration, number>>;
  /** Threshold pace in seconds per 500 m, used to read a step's effort. */
  thresholdPaceSecondsPer500m?: number | null;
  /** Usual stroke rate, used to estimate steps that end by strokes. */
  usualStrokeRateSpm?: number | null;
  feeling?: Feeling;
  /** Training done outside PaddleERG in the last two days. */
  otherTraining?: OtherTraining;
  /** Built-in workouts declare their effort when they have no pace target. */
  intensity?: WorkoutIntensity;
  /** The athlete chose this duration and the coach adapts intensity to their fitness. */
  athleteChosenDuration?: boolean;
}

export type LoadLimitId =
  | 'medical'
  | 'illness'
  | 'feeling'
  | 'unknown-length'
  | 'session-length'
  | 'new-user'
  | 'hard-sessions'
  | 'weekly-time'
  | 'pace'
  | 'other-training';

export interface LoadViolation {
  id: LoadLimitId;
  message: string;
}

export interface LoadCheck {
  ok: boolean;
  /** No paddle workout should be offered. */
  restOnly: boolean;
  medicalHelp: boolean;
  message: string | null;
  violations: LoadViolation[];
  intensity: WorkoutIntensity;
}

const MEDICAL: ReadonlySet<Feeling> = new Set(['chest-pain', 'fainting', 'breathless']);
const ILLNESS: ReadonlySet<Feeling> = new Set(['ill', 'pain']);
const TIRED: ReadonlySet<Feeling> = new Set(['tired', 'sore']);

const RANK: Record<Exclude<WorkoutIntensity, 'unknown'>, number> = {
  easy: 0,
  steady: 1,
  threshold: 2,
  hard: 3,
};

/** Effort of a pace against threshold. Slower than the easy band still counts as easy. */
export function intensityForPace(
  secondsPer500m: number,
  thresholdPaceSecondsPer500m: number
): Exclude<WorkoutIntensity, 'unknown'> {
  const share = thresholdPaceSecondsPer500m / secondsPer500m;
  if (share < EASY_TO) return 'easy';
  if (share < STEADY_TO) return 'steady';
  if (share < THRESHOLD_TO) return 'threshold';
  return 'hard';
}

function harder(
  a: WorkoutIntensity,
  b: WorkoutIntensity
): WorkoutIntensity {
  if (a === 'unknown' || b === 'unknown') return 'unknown';
  return RANK[a] >= RANK[b] ? a : b;
}

/** Hardest paddle step. Unknown when any paddle step's effort cannot be read. */
export function workoutIntensity(
  workout: Pick<StructuredWorkout, 'blocks' | 'skipLastRest' | 'coaching'>,
  thresholdPaceSecondsPer500m?: number | null,
  declared?: WorkoutIntensity
): WorkoutIntensity {
  if (isBaselineTest(workout)) return workout.coaching?.test === 'beginner' ? 'steady' : 'hard';
  if (declared && declared !== 'unknown') return declared;
  let intensity: WorkoutIntensity = 'easy';
  let sawPaddle = false;
  for (const step of expandWorkout(workout)) {
    if (step.kind !== 'paddle') continue;
    sawPaddle = true;
    const pace = step.target?.type === 'pace' ? step.target.secondsPer500m : null;
    if (pace == null || thresholdPaceSecondsPer500m == null || thresholdPaceSecondsPer500m <= 0) {
      return 'unknown';
    }
    intensity = harder(intensity, intensityForPace(pace, thresholdPaceSecondsPer500m));
  }
  return sawPaddle ? intensity : 'unknown';
}

function inWindow(session: LoadHistorySession, now: number, days: number): boolean {
  return session.startedAt >= now - days * DAY_MS && session.startedAt <= now;
}

function sessionsIn(
  history: readonly LoadHistorySession[],
  now: number,
  days: number
): LoadHistorySession[] {
  return history.filter((session) => inWindow(session, now, days));
}

function stepSeconds(
  end: StructuredWorkout['blocks'][number]['steps'][number]['end'],
  pace: number | null,
  strokeRateSpm?: number | null
): number | null {
  if (end.type === 'time') return end.seconds;
  if (end.type === 'distance' && pace) return (end.meters / 500) * pace;
  if (end.type === 'strokes' && strokeRateSpm != null && strokeRateSpm > 0) {
    return (end.count / strokeRateSpm) * 60;
  }
  return null;
}

/** Session totals, estimating distance from threshold pace and strokes from the usual rate. */
export function loadWorkoutTotals(
  workout: Pick<StructuredWorkout, 'blocks' | 'skipLastRest'>,
  context: Pick<LoadContext, 'thresholdPaceSecondsPer500m' | 'usualStrokeRateSpm'>
): { seconds: number | null; paddleMeters: number | null } {
  const known = workoutTotals(workout);
  if (known.seconds != null) {
    return { seconds: known.seconds, paddleMeters: known.paddleMeters };
  }
  const fallbackPace =
    context.thresholdPaceSecondsPer500m != null && context.thresholdPaceSecondsPer500m > 0
      ? context.thresholdPaceSecondsPer500m
      : null;
  let seconds: number | null = 0;
  let paddleMeters: number | null = 0;
  for (const { kind, end, target } of expandWorkout(workout)) {
    const pace = target?.type === 'pace' ? target.secondsPer500m : fallbackPace;
    const stepTime = stepSeconds(end, pace, context.usualStrokeRateSpm);
    seconds = seconds == null || stepTime == null ? null : seconds + stepTime;
    if (kind === 'paddle') {
      let meters: number | null = null;
      if (end.type === 'distance') meters = end.meters;
      else if (end.type === 'time' && pace) meters = (end.seconds / pace) * 500;
      else if (end.type === 'strokes' && pace && context.usualStrokeRateSpm) {
        meters = ((end.count / context.usualStrokeRateSpm) * 60 * 500) / pace;
      }
      paddleMeters = paddleMeters == null || meters == null ? null : paddleMeters + meters;
    }
  }
  return {
    seconds: seconds == null ? null : Math.round(seconds),
    paddleMeters: paddleMeters == null ? known.paddleMeters : Math.round(paddleMeters),
  };
}

function closestDuration(seconds: number): BestEffortDuration {
  return BEST_EFFORT_DURATIONS.reduce((best, duration) =>
    Math.abs(duration - seconds) < Math.abs(best - seconds) ? duration : best
  );
}

function fastestBest(
  best: Partial<Record<BestEffortDuration, number>> | undefined
): number | null {
  if (!best) return null;
  const values = BEST_EFFORT_DURATIONS.map((d) => best[d]).filter((v): v is number => v != null && v > 0);
  return values.length ? Math.min(...values) : null;
}

function isHardIntensity(intensity: WorkoutIntensity): boolean {
  return intensity === 'threshold' || intensity === 'hard';
}

function isEasyOrSteady(intensity: WorkoutIntensity): boolean {
  return intensity === 'easy' || intensity === 'steady';
}

/**
 * Checks one planned workout against the load limits.
 * History is only workouts recorded in the last 30 days that the caller includes.
 */
export function checkLoadLimits(
  workout: Pick<StructuredWorkout, 'blocks' | 'skipLastRest' | 'coaching'>,
  context: LoadContext
): LoadCheck {
  const intensity = workoutIntensity(
    workout,
    context.thresholdPaceSecondsPer500m,
    context.intensity
  );
  const feeling = context.feeling ?? 'good';

  if (MEDICAL.has(feeling)) {
    return {
      ok: false,
      restOnly: true,
      medicalHelp: true,
      message: MEDICAL_HELP_MESSAGE,
      violations: [{ id: 'medical', message: MEDICAL_HELP_MESSAGE }],
      intensity,
    };
  }
  if (ILLNESS.has(feeling)) {
    const message = 'Rest only while you are ill or in pain.';
    return {
      ok: false,
      restOnly: true,
      medicalHelp: false,
      message,
      violations: [{ id: 'illness', message }],
      intensity,
    };
  }

  const violations: LoadViolation[] = [];
  const totals = loadWorkoutTotals(workout, context);
  const recent = sessionsIn(context.history, context.now, LOOKBACK_DAYS);
  const newUser = recent.length < NEW_USER_WORKOUTS;
  const otherTraining = context.otherTraining ?? 'none';

  if (TIRED.has(feeling) && intensity !== 'easy') {
    violations.push({
      id: 'feeling',
      message: 'When you feel tired or sore, choose an easy workout or rest.',
    });
  }

  if (otherTraining === 'hard' && isHardIntensity(intensity)) {
    violations.push({
      id: 'other-training',
      message: 'After hard training in the last two days, choose an easy or steady workout or rest.',
    });
  }

  if (totals.seconds == null) {
    violations.push({
      id: 'unknown-length',
      message: 'This workout has no fixed length, so its load cannot be checked.',
    });
  }

  const chosenDuration = context.athleteChosenDuration === true;
  if (!chosenDuration && !newUser && totals.seconds != null) {
    const longestSeconds = Math.max(0, ...recent.map((s) => s.activeSeconds));
    if (longestSeconds > 0 && totals.seconds > longestSeconds * SESSION_LENGTH_HEADROOM) {
      violations.push({
        id: 'session-length',
        message: 'This session is more than 10% longer than the longest session in the last 30 days.',
      });
    }
  }
  if (!chosenDuration && !newUser && totals.paddleMeters != null) {
    const distances = recent
      .map((s) => s.distanceMeters)
      .filter((d): d is number => d != null && d > 0);
    const longestMeters = distances.length ? Math.max(...distances) : 0;
    if (longestMeters > 0 && totals.paddleMeters > longestMeters * SESSION_LENGTH_HEADROOM) {
      violations.push({
        id: 'session-length',
        message:
          'This session is more than 10% farther than the longest session in the last 30 days.',
      });
    }
  }

  if (newUser) {
    if (!chosenDuration && totals.seconds != null && totals.seconds > NEW_USER_MAX_SECONDS) {
      violations.push({
        id: 'new-user',
        message: 'Until 3 workouts are recorded in the last 30 days, keep sessions to 30 minutes.',
      });
    }
    // The dedicated baseline test is the one hard workout an experienced athlete can take first.
    const baselineException = isBaselineTest(workout) && workout.coaching?.test === 'standard';
    if (!isEasyOrSteady(intensity) && !baselineException) {
      violations.push({
        id: 'new-user',
        message: 'Until 3 workouts are recorded in the last 30 days, keep sessions easy or steady.',
      });
    }
  }

  if (isHardIntensity(intensity)) {
    const hard = context.history.filter((s) => s.hard && s.startedAt <= context.now);
    const lastHard = hard.reduce<number | null>(
      (latest, s) => (latest == null || s.startedAt > latest ? s.startedAt : latest),
      null
    );
    if (lastHard != null && context.now - lastHard < HARD_SESSION_GAP_MS) {
      violations.push({
        id: 'hard-sessions',
        message: 'Leave 48 hours between hard sessions.',
      });
    }
    const hardThisWeek = hard.filter((s) => inWindow(s, context.now, WEEK_DAYS)).length;
    if (hardThisWeek >= HARD_SESSIONS_IN_7_DAYS) {
      violations.push({
        id: 'hard-sessions',
        message: 'At most 3 hard sessions in 7 days.',
      });
    }
  }

  // New users are capped by session length instead; a thin history makes the average tiny.
  if (!chosenDuration && !newUser && totals.seconds != null) {
    const fourWeeks = sessionsIn(context.history, context.now, FOUR_WEEKS_DAYS);
    const average = fourWeeks.reduce((sum, s) => sum + s.activeSeconds, 0) / 4;
    if (average > 0) {
      const week = sessionsIn(context.history, context.now, WEEK_DAYS).reduce(
        (sum, s) => sum + s.activeSeconds,
        0
      );
      if (week + totals.seconds > average * WEEKLY_TIME_HEADROOM) {
        violations.push({
          id: 'weekly-time',
          message: 'This week would be more than 20% above the 4-week average.',
        });
      }
    }
  }

  const best = context.bestPaceSecondsPer500m;
  for (const step of expandWorkout(workout)) {
    if (step.kind !== 'paddle' || step.target?.type !== 'pace') continue;
    const pace = step.target.secondsPer500m;
    const seconds = stepSeconds(step.end, pace, context.usualStrokeRateSpm);
    const durationBest =
      seconds != null ? best?.[closestDuration(seconds)] : fastestBest(best);
    if (durationBest != null && durationBest > 0 && pace < durationBest) {
      violations.push({
        id: 'pace',
        message: 'A target pace is faster than the best pace recorded for that duration.',
      });
      break;
    }
  }

  return {
    ok: violations.length === 0,
    restOnly: false,
    medicalHelp: false,
    message: violations[0]?.message ?? null,
    violations,
    intensity,
  };
}
