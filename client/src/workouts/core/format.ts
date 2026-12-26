/**
 * Structured workout format, version 1.
 *
 * Everything in `workouts/core` is plain TypeScript with no React Native, Expo
 * or app imports, so it can move to a package shared with the server.
 */

export const WORKOUT_FORMAT_VERSION = 1;

export type StepKind = 'paddle' | 'rest';

/** What ends a step. */
export type StepEnd =
  | { type: 'time'; seconds: number }
  | { type: 'distance'; meters: number }
  | { type: 'strokes'; count: number }
  /** The athlete taps to move on. */
  | { type: 'manual' };

export type StepEndType = StepEnd['type'];

export type StepTarget =
  | { type: 'pace'; secondsPer500m: number }
  | { type: 'power'; watts: number }
  | { type: 'strokeRate'; spm: number };

export type StepTargetType = StepTarget['type'];

export interface WorkoutStep {
  kind: StepKind;
  end: StepEnd;
  /** Only paddle steps can have a target. */
  target: StepTarget | null;
}

/** One or more steps, done `repeat` times. A single step is a block with repeat 1. */
export interface WorkoutBlock {
  repeat: number;
  steps: WorkoutStep[];
}

export interface StructuredWorkout {
  version: typeof WORKOUT_FORMAT_VERSION;
  /** Stable for the life of the workout; edits keep it. */
  id: string;
  name: string;
  blocks: WorkoutBlock[];
  /** Leave out rest that would come after the last paddle step. */
  skipLastRest: boolean;
}

export const WORKOUT_LIMITS = {
  idLength: 64,
  nameLength: 60,
  blocks: 50,
  stepsPerBlock: 20,
  repeat: { min: 1, max: 99 },
  /** Steps after repeats are written out. */
  totalSteps: 500,
  seconds: { min: 1, max: 14_400 },
  meters: { min: 1, max: 100_000 },
  strokes: { min: 1, max: 20_000 },
  secondsPer500m: { min: 60, max: 900 },
  watts: { min: 1, max: 2_000 },
  spm: { min: 5, max: 200 },
} as const;

export interface WorkoutFormatError {
  /** Location in the input, such as `blocks[0].steps[1].end.seconds`. */
  path: string;
  message: string;
}

export type WorkoutParseResult =
  | { ok: true; workout: StructuredWorkout }
  | { ok: false; errors: WorkoutFormatError[] };

type Range = { min: number; max: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates untrusted input and returns a clean copy without unknown fields. */
export function parseWorkout(input: unknown): WorkoutParseResult {
  const errors: WorkoutFormatError[] = [];
  const fail = (path: string, message: string) => {
    errors.push({ path, message });
  };

  const whole = (value: unknown, path: string, { min, max }: Range): number => {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      fail(path, 'Must be a whole number.');
      return min;
    }
    if (value < min || value > max) {
      fail(path, `Must be from ${min} to ${max}.`);
      return min;
    }
    return value;
  };

  const text = (value: unknown, path: string, maxLength: number): string => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (!trimmed) fail(path, 'Must not be empty.');
    else if (trimmed.length > maxLength) fail(path, `Must be ${maxLength} characters or fewer.`);
    return trimmed;
  };

  const parseEnd = (value: unknown, path: string): StepEnd => {
    const end = isRecord(value) ? value : {};
    switch (end.type) {
      case 'time':
        return {
          type: 'time',
          seconds: whole(end.seconds, `${path}.seconds`, WORKOUT_LIMITS.seconds),
        };
      case 'distance':
        return {
          type: 'distance',
          meters: whole(end.meters, `${path}.meters`, WORKOUT_LIMITS.meters),
        };
      case 'strokes':
        return {
          type: 'strokes',
          count: whole(end.count, `${path}.count`, WORKOUT_LIMITS.strokes),
        };
      case 'manual':
        return { type: 'manual' };
      default:
        fail(`${path}.type`, 'Must be time, distance, strokes or manual.');
        return { type: 'manual' };
    }
  };

  const parseTarget = (value: unknown, path: string): StepTarget | null => {
    if (value == null) return null;
    const target = isRecord(value) ? value : {};
    switch (target.type) {
      case 'pace':
        return {
          type: 'pace',
          secondsPer500m: whole(
            target.secondsPer500m,
            `${path}.secondsPer500m`,
            WORKOUT_LIMITS.secondsPer500m
          ),
        };
      case 'power':
        return {
          type: 'power',
          watts: whole(target.watts, `${path}.watts`, WORKOUT_LIMITS.watts),
        };
      case 'strokeRate':
        return { type: 'strokeRate', spm: whole(target.spm, `${path}.spm`, WORKOUT_LIMITS.spm) };
      default:
        fail(`${path}.type`, 'Must be pace, power or strokeRate.');
        return null;
    }
  };

  const parseStep = (value: unknown, path: string): WorkoutStep => {
    const step = isRecord(value) ? value : {};
    const kind: StepKind = step.kind === 'rest' ? 'rest' : 'paddle';
    if (step.kind !== 'paddle' && step.kind !== 'rest') {
      fail(`${path}.kind`, 'Must be paddle or rest.');
    }
    const target = parseTarget(step.target, `${path}.target`);
    if (kind === 'rest' && target) fail(`${path}.target`, 'A rest step cannot have a target.');
    return { kind, end: parseEnd(step.end, `${path}.end`), target };
  };

  const parseBlock = (value: unknown, path: string): WorkoutBlock => {
    const block = isRecord(value) ? value : {};
    const steps = Array.isArray(block.steps) ? block.steps : [];
    if (steps.length < 1 || steps.length > WORKOUT_LIMITS.stepsPerBlock) {
      fail(`${path}.steps`, `Must have 1 to ${WORKOUT_LIMITS.stepsPerBlock} steps.`);
    }
    return {
      repeat: whole(block.repeat, `${path}.repeat`, WORKOUT_LIMITS.repeat),
      steps: steps
        .slice(0, WORKOUT_LIMITS.stepsPerBlock)
        .map((s, i) => parseStep(s, `${path}.steps[${i}]`)),
    };
  };

  if (!isRecord(input)) {
    return { ok: false, errors: [{ path: '', message: 'Must be an object.' }] };
  }
  if (input.version !== WORKOUT_FORMAT_VERSION) {
    // Other versions may have a different shape, so further errors would mislead.
    return {
      ok: false,
      errors: [{ path: 'version', message: `Must be ${WORKOUT_FORMAT_VERSION}.` }],
    };
  }

  const rawBlocks = Array.isArray(input.blocks) ? input.blocks : [];
  if (rawBlocks.length < 1 || rawBlocks.length > WORKOUT_LIMITS.blocks) {
    fail('blocks', `Must have 1 to ${WORKOUT_LIMITS.blocks} blocks.`);
  }
  if (typeof input.skipLastRest !== 'boolean') fail('skipLastRest', 'Must be true or false.');

  const workout: StructuredWorkout = {
    version: WORKOUT_FORMAT_VERSION,
    id: text(input.id, 'id', WORKOUT_LIMITS.idLength),
    name: text(input.name, 'name', WORKOUT_LIMITS.nameLength),
    blocks: rawBlocks
      .slice(0, WORKOUT_LIMITS.blocks)
      .map((b, i) => parseBlock(b, `blocks[${i}]`)),
    skipLastRest: input.skipLastRest === true,
  };

  if (errors.length === 0) {
    if (!workout.blocks.some((b) => b.steps.some((s) => s.kind === 'paddle'))) {
      fail('blocks', 'Must have at least one paddle step.');
    }
    const total = workout.blocks.reduce((n, b) => n + b.repeat * b.steps.length, 0);
    if (total > WORKOUT_LIMITS.totalSteps) {
      fail('blocks', `Must have ${WORKOUT_LIMITS.totalSteps} steps or fewer, counting repeats.`);
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, workout };
}

/** A step in the order it is done, with repeats written out. */
export interface PlannedStep extends WorkoutStep {
  blockIndex: number;
  stepIndex: number;
  /** 1-based round of the block's repeat. */
  round: number;
}

export function expandWorkout(
  workout: Pick<StructuredWorkout, 'blocks' | 'skipLastRest'>
): PlannedStep[] {
  const steps: PlannedStep[] = [];
  workout.blocks.forEach((block, blockIndex) => {
    for (let round = 1; round <= block.repeat; round++) {
      block.steps.forEach((step, stepIndex) => {
        steps.push({ ...step, blockIndex, stepIndex, round });
      });
    }
  });
  if (workout.skipLastRest) {
    while (steps.length > 0 && steps[steps.length - 1].kind === 'rest') steps.pop();
  }
  return steps;
}

export interface WorkoutTotals {
  /** Null when any step's length in time cannot be worked out. */
  seconds: number | null;
  secondsEstimated: boolean;
  paddleSeconds: number | null;
  /** Paddle steps only. Null when any of them has no known distance. */
  paddleMeters: number | null;
  paddleMetersEstimated: boolean;
}

/** Planned totals. Pace targets fill in time for distance steps and the reverse. */
export function workoutTotals(
  workout: Pick<StructuredWorkout, 'blocks' | 'skipLastRest'>
): WorkoutTotals {
  let seconds: number | null = 0;
  let paddleSeconds: number | null = 0;
  let paddleMeters: number | null = 0;
  let secondsEstimated = false;
  let paddleMetersEstimated = false;

  for (const { kind, end, target } of expandWorkout(workout)) {
    const pace = target?.type === 'pace' ? target.secondsPer500m : null;
    let stepSeconds: number | null = null;
    let stepMeters: number | null = null;
    if (end.type === 'time') {
      stepSeconds = end.seconds;
      if (pace) {
        stepMeters = (end.seconds / pace) * 500;
        paddleMetersEstimated = true;
      }
    } else if (end.type === 'distance') {
      stepMeters = end.meters;
      if (pace) {
        stepSeconds = (end.meters / 500) * pace;
        secondsEstimated = true;
      }
    }
    seconds = seconds == null || stepSeconds == null ? null : seconds + stepSeconds;
    if (kind === 'paddle') {
      paddleSeconds =
        paddleSeconds == null || stepSeconds == null ? null : paddleSeconds + stepSeconds;
      paddleMeters = paddleMeters == null || stepMeters == null ? null : paddleMeters + stepMeters;
    }
  }

  const round = (n: number | null) => (n == null ? null : Math.round(n));
  return {
    seconds: round(seconds),
    secondsEstimated,
    paddleSeconds: round(paddleSeconds),
    paddleMeters: round(paddleMeters),
    paddleMetersEstimated,
  };
}
