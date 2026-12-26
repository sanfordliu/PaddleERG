import {
  expandWorkout,
  type PlannedStep,
  type StepEnd,
  type StepKind,
  type StructuredWorkout,
} from './format';

/** Session totals so far. Paused time, and metres before Start, are never in them. */
export interface SessionTotals {
  elapsedMs: number;
  distanceMeters: number;
  strokeCount: number;
}

export type StepOutcome =
  | 'completed'
  | 'skipped'
  /** The session was finished during this step. */
  | 'stopped';

/** What was actually done in one step. */
export interface StepResult {
  /** Position in the expanded workout, from 0. */
  index: number;
  blockIndex: number;
  stepIndex: number;
  /** 1-based round of the block's repeat. */
  round: number;
  kind: StepKind;
  outcome: StepOutcome;
  seconds: number;
  meters: number;
  strokes: number;
  averagePaceSecondsPer500m: number | null;
  averageHeartRateBpm: number | null;
  maxHeartRateBpm: number | null;
}

interface HeartRateTally {
  /** Sum of bpm x milliseconds, so uneven reading rates do not skew the average. */
  bpmMs: number;
  ms: number;
  max: number;
}

/** Plain data, so it can be persisted mid-workout. */
export interface IntervalRun {
  workout: StructuredWorkout;
  index: number;
  /** Session totals when the current step began. */
  stepStart: SessionTotals;
  /** Totals at the last update, used to find where a step ended between updates. */
  last: SessionTotals;
  heartRate: HeartRateTally;
  results: StepResult[];
  done: boolean;
}

/** Outside this range it is a sensor fault. Every heart rate figure uses this, so they agree. */
export const isPlausibleHeartRate = (bpm: number | null | undefined): bpm is number =>
  bpm != null && bpm >= 40 && bpm <= 220;

const NO_HEART_RATE: HeartRateTally = { bpmMs: 0, ms: 0, max: 0 };

const expanded = new WeakMap<StructuredWorkout, PlannedStep[]>();

export function runSteps(run: IntervalRun): PlannedStep[] {
  let steps = expanded.get(run.workout);
  if (!steps) {
    steps = expandWorkout(run.workout);
    expanded.set(run.workout, steps);
  }
  return steps;
}

export function startRun(workout: StructuredWorkout, at: SessionTotals): IntervalRun {
  return {
    workout,
    index: 0,
    stepStart: at,
    last: at,
    heartRate: NO_HEART_RATE,
    results: [],
    done: expandWorkout(workout).length === 0,
  };
}

type TotalsKey = keyof SessionTotals;

/** The total that ends a step, and how much of it the step needs. */
function goalOf(end: StepEnd): { key: TotalsKey; amount: number } | null {
  switch (end.type) {
    case 'time':
      return { key: 'elapsedMs', amount: end.seconds * 1000 };
    case 'distance':
      return { key: 'distanceMeters', amount: end.meters };
    case 'strokes':
      return { key: 'strokeCount', amount: end.count };
    case 'manual':
      return null;
  }
}

function lerp(a: SessionTotals, b: SessionTotals, f: number): SessionTotals {
  const mix = (key: TotalsKey) => a[key] + (b[key] - a[key]) * f;
  return {
    elapsedMs: mix('elapsedMs'),
    distanceMeters: mix('distanceMeters'),
    strokeCount: mix('strokeCount'),
  };
}

/** Totals at the moment the step's goal was reached, or null if it has not been. */
function findStepEnd(
  end: StepEnd,
  start: SessionTotals,
  last: SessionTotals,
  now: SessionTotals
): SessionTotals | null {
  const goal = goalOf(end);
  if (!goal) return null;
  const { key } = goal;
  const target = start[key] + goal.amount;
  if (now[key] < target) return null;
  const span = now[key] - last[key];
  const fraction = span > 0 ? Math.max(0, (target - last[key]) / span) : 0;
  return { ...lerp(last, now, fraction), [key]: target };
}

function moveTo(run: IntervalRun, to: SessionTotals, heartRateBpm?: number): IntervalRun {
  const ms = to.elapsedMs - run.last.elapsedMs;
  const heartRate =
    isPlausibleHeartRate(heartRateBpm) && ms > 0
      ? {
          bpmMs: run.heartRate.bpmMs + heartRateBpm * ms,
          ms: run.heartRate.ms + ms,
          max: Math.max(run.heartRate.max, heartRateBpm),
        }
      : run.heartRate;
  return { ...run, last: to, heartRate };
}

/** Slower than an hour per 500 m is drifting, not a pace. */
const SLOWEST_PACE = 3600;

export function averagePace(seconds: number, meters: number): number | null {
  if (seconds <= 0 || meters <= 0) return null;
  const pace = (seconds / meters) * 500;
  return pace <= SLOWEST_PACE ? pace : null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function currentResult(run: IntervalRun, outcome: StepOutcome): StepResult {
  const seconds = (run.last.elapsedMs - run.stepStart.elapsedMs) / 1000;
  const meters = run.last.distanceMeters - run.stepStart.distanceMeters;
  const pace = averagePace(seconds, meters);
  const { bpmMs, ms, max } = run.heartRate;
  const { blockIndex, stepIndex, round, kind } = runSteps(run)[run.index];
  return {
    index: run.index,
    blockIndex,
    stepIndex,
    round,
    kind,
    outcome,
    seconds: round1(seconds),
    meters: round1(meters),
    strokes: Math.round(run.last.strokeCount - run.stepStart.strokeCount),
    averagePaceSecondsPer500m: pace == null ? null : round1(pace),
    averageHeartRateBpm: ms > 0 ? Math.round(bpmMs / ms) : null,
    maxHeartRateBpm: ms > 0 ? max : null,
  };
}

function closeStep(run: IntervalRun, outcome: StepOutcome): IntervalRun {
  const index = run.index + 1;
  return {
    ...run,
    index,
    stepStart: run.last,
    heartRate: NO_HEART_RATE,
    results: [...run.results, currentResult(run, outcome)],
    done: index >= runSteps(run).length,
  };
}

/**
 * Moves the run on to new session totals. Ends every step whose goal was
 * reached since the last update, and gives any overshoot to the next step.
 */
export function advanceRun(
  run: IntervalRun,
  totals: SessionTotals,
  heartRateBpm?: number
): IntervalRun {
  if (run.done) return run;
  const now: SessionTotals = {
    elapsedMs: Math.max(totals.elapsedMs, run.last.elapsedMs),
    distanceMeters: Math.max(totals.distanceMeters, run.last.distanceMeters),
    strokeCount: Math.max(totals.strokeCount, run.last.strokeCount),
  };
  let next = run;
  while (!next.done) {
    const end = findStepEnd(runSteps(next)[next.index].end, next.stepStart, next.last, now);
    if (!end) break;
    next = closeStep(moveTo(next, end, heartRateBpm), 'completed');
  }
  return next.done ? next : moveTo(next, now, heartRateBpm);
}

/**
 * Ends the current step early. A manual step counts as completed, any other as
 * skipped. `index` is the step the athlete saw, so a tap that lands just after
 * the step ended by itself does not skip the next one.
 */
export function endStep(run: IntervalRun, index: number): IntervalRun {
  if (run.done || run.index !== index) return run;
  const manual = runSteps(run)[index].end.type === 'manual';
  return closeStep(run, manual ? 'completed' : 'skipped');
}

/** Results so far, including the unfinished step when the session stops during one. */
export function runResults(run: IntervalRun): StepResult[] {
  return run.done ? run.results : [...run.results, currentResult(run, 'stopped')];
}

/** A structured session's plan and what was done, stored with the finished session. */
export interface StructuredResult {
  /** Copy of the workout as it was when the session started. */
  workout: StructuredWorkout;
  /** Steps that were reached, in order. */
  steps: StepResult[];
}

export interface StepProgress {
  step: PlannedStep;
  seconds: number;
  meters: number;
  strokes: number;
  /** Amount done and needed in the step's own unit. Null goal for manual steps. */
  done: number;
  goal: number | null;
  remaining: number | null;
  /** From 0 to 1. */
  fraction: number;
  averagePaceSecondsPer500m: number | null;
}

export function stepProgress(run: IntervalRun): StepProgress | null {
  const step = runSteps(run)[run.index];
  if (!step) return null;
  const seconds = (run.last.elapsedMs - run.stepStart.elapsedMs) / 1000;
  const meters = run.last.distanceMeters - run.stepStart.distanceMeters;
  const strokes = run.last.strokeCount - run.stepStart.strokeCount;
  const { end } = step;
  let done = seconds;
  let goal: number | null = null;
  if (end.type === 'time') goal = end.seconds;
  if (end.type === 'distance') [done, goal] = [meters, end.meters];
  if (end.type === 'strokes') [done, goal] = [strokes, end.count];
  return {
    step,
    seconds,
    meters,
    strokes,
    done,
    goal,
    remaining: goal == null ? null : Math.max(0, goal - done),
    fraction: goal == null ? 0 : Math.min(1, done / goal),
    averagePaceSecondsPer500m: averagePace(seconds, meters),
  };
}

/** Seconds until the step ends. An estimate for distance and strokes, null if unknown. */
export function secondsToStepEnd(
  progress: StepProgress,
  live: { paceSecondsPer500m?: number; strokeRateSpm?: number }
): number | null {
  const { step, remaining } = progress;
  if (remaining == null) return null;
  switch (step.end.type) {
    case 'time':
      return remaining;
    case 'distance': {
      const pace = live.paceSecondsPer500m || progress.averagePaceSecondsPer500m;
      return pace ? (remaining / 500) * pace : null;
    }
    case 'strokes': {
      const perMinute =
        live.strokeRateSpm ||
        (progress.seconds > 0 ? (progress.strokes / progress.seconds) * 60 : 0);
      return perMinute ? (remaining / perMinute) * 60 : null;
    }
    default:
      return null;
  }
}

const COUNTDOWN_SECONDS = 3;

/**
 * The 3, 2 or 1 to show and sound before a step ends, or null outside the last
 * three seconds. `previous` is the number already given in this step: estimates
 * for distance and strokes can move, and a countdown must not go back up.
 */
export function countdownNumber(secondsLeft: number | null, previous: number | null): number | null {
  if (secondsLeft == null || secondsLeft > COUNTDOWN_SECONDS) return previous;
  const n = Math.max(1, Math.ceil(secondsLeft));
  return previous == null ? n : Math.min(previous, n);
}
