/**
 * Converts a simple AI draft into the shared workout format.
 * Code owns paces, IDs, names, skip-last-rest, totals and size limits.
 */

import {
  WORKOUT_FORMAT_VERSION,
  WORKOUT_LIMITS,
  parseWorkout,
  workoutTotals,
  type StructuredWorkout,
  type WorkoutBlock,
  type WorkoutFormatError,
  type WorkoutStep,
} from './format';

export const AI_WORKOUT_LIMITS = {
  drafts: 3,
  blocks: WORKOUT_LIMITS.blocks,
  stepsPerBlock: WORKOUT_LIMITS.stepsPerBlock,
  repeat: 20,
  seconds: 4 * 60 * 60,
  whyLength: 400,
} as const;

export const AI_EFFORTS = ['easy', 'steady', 'threshold', 'hard', 'rest'] as const;
export type AiEffort = (typeof AI_EFFORTS)[number];

export type AiEndsBy = 'time' | 'distance';

export interface AiDraftStep {
  effort: AiEffort;
  endsBy: AiEndsBy;
  amount: number;
}

export interface AiDraftBlock {
  repeat: number;
  steps: AiDraftStep[];
}

/** What the model writes. The app owns paces, IDs and totals. */
export interface AiWorkoutDraft {
  blocks: AiDraftBlock[];
  why: string;
  /** Short description of the workout's purpose. */
  title?: string;
}

/** Midpoint of each pace band, as a share of threshold speed. */
export const PACE_BAND_MID = {
  easy: (0.8 + 0.9) / 2,
  steady: (0.9 + 0.96) / 2,
  threshold: (0.96 + 1.02) / 2,
  hard: (1.02 + 1.1) / 2,
} as const;

export type ConvertDraftResult =
  | { ok: true; workout: StructuredWorkout; draft: AiWorkoutDraft }
  | { ok: false; errors: WorkoutFormatError[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEffort(value: unknown): value is AiEffort {
  return typeof value === 'string' && (AI_EFFORTS as readonly string[]).includes(value);
}

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const m = Math.floor(s / 60);
  const sec = String(s % 60).padStart(2, '0');
  return `${m}:${sec}`;
}

function formatMeters(meters: number): string {
  return `${String(Math.round(meters)).replace(/\B(?=(\d{3})+$)/g, ',')} m`;
}

/** Pace at the middle of the band. Null when the sport has no threshold pace yet. */
export function midBandPace(
  effort: Exclude<AiEffort, 'rest'>,
  thresholdPaceSecondsPer500m: number | null | undefined
): number | null {
  if (thresholdPaceSecondsPer500m == null || thresholdPaceSecondsPer500m <= 0) return null;
  const pace = Math.round(thresholdPaceSecondsPer500m / PACE_BAND_MID[effort]);
  if (pace < WORKOUT_LIMITS.secondsPer500m.min) return WORKOUT_LIMITS.secondsPer500m.min;
  if (pace > WORKOUT_LIMITS.secondsPer500m.max) return WORKOUT_LIMITS.secondsPer500m.max;
  return pace;
}

function endOf(step: AiDraftStep): WorkoutStep['end'] {
  return step.endsBy === 'time'
    ? { type: 'time', seconds: step.amount }
    : { type: 'distance', meters: step.amount };
}

function toStep(step: AiDraftStep, threshold: number | null | undefined): WorkoutStep {
  if (step.effort === 'rest') return { kind: 'rest', end: endOf(step), target: null };
  const pace = midBandPace(step.effort, threshold);
  return {
    kind: 'paddle',
    end: endOf(step),
    target: pace == null ? null : { type: 'pace', secondsPer500m: pace },
  };
}

function stepName(step: WorkoutStep): string {
  const length =
    step.end.type === 'time'
      ? formatClock(step.end.seconds)
      : step.end.type === 'distance'
        ? formatMeters(step.end.meters)
        : '';
  if (step.kind === 'rest') return `${length} rest`;
  if (step.target?.type === 'pace') return `${length} at ${formatClock(step.target.secondsPer500m)}`;
  return length;
}

function blockName(block: WorkoutBlock): string {
  const inner = block.steps.map(stepName).join(', ');
  if (block.repeat === 1) return inner;
  return block.steps.length > 1 && block.steps.filter((s) => s.kind === 'paddle').length > 1
    ? `${block.repeat} x (${inner})`
    : `${block.repeat} x ${inner}`;
}

/** Name written by code, such as "4 x 500 m at 2:30". Never taken from the model. */
export function aiWorkoutName(workout: Pick<StructuredWorkout, 'blocks'>): string {
  const paddles = workout.blocks
    .map((block) => ({ ...block, steps: block.steps.filter((step) => step.kind === 'paddle') }))
    .filter((block) => block.steps.length > 0);
  const named = paddles.length === 1 ? blockName(paddles[0]) : paddles.map(blockName).join(', then ');
  const name = named.charAt(0).toUpperCase() + named.slice(1);
  if (!name.trim()) return 'Workout';
  return name.length > WORKOUT_LIMITS.nameLength
    ? `${name.slice(0, WORKOUT_LIMITS.nameLength - 1).trimEnd()}…`
    : name;
}

const EFFORT_RANK: Record<Exclude<AiEffort, 'rest'>, number> = {
  easy: 0,
  steady: 1,
  threshold: 2,
  hard: 3,
};

function draftLength(step: AiDraftStep): string {
  if (step.endsBy === 'distance') return formatMeters(step.amount);
  const seconds = Math.round(step.amount);
  if (seconds < 120 && seconds % 60 !== 0) return `${seconds} sec`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} sec`;
}

function shortenName(name: string, limit: number = WORKOUT_LIMITS.nameLength): string {
  if (name.length <= limit) return name;
  const cut = name.slice(0, limit - 1);
  const space = name[limit - 1] === ' ' ? cut.length : cut.lastIndexOf(' ');
  return `${(space > limit / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Names an AI workout by its purpose and the intensity of its main set. */
export function aiDraftName(draft: AiWorkoutDraft): string {
  const steps = draft.blocks.flatMap((block) =>
    block.steps.map((step) => ({ ...step, repeat: block.repeat }))
  );
  let start = 0;
  let end = steps.length;
  if (steps.length > 2 && steps[0].effort === 'easy' && steps[0].repeat === 1) start = 1;
  if (end - start > 1 && steps[end - 1].effort === 'easy' && steps[end - 1].repeat === 1) end -= 1;
  const main = steps.slice(start, end).filter((step) => step.effort !== 'rest');
  const paddles = main.length ? main : steps.filter((step) => step.effort !== 'rest');
  if (!paddles.length) return 'Workout';

  const totals = new Map<Exclude<AiEffort, 'rest'>, number>();
  for (const step of paddles) {
    if (step.effort === 'rest') continue;
    totals.set(step.effort, (totals.get(step.effort) ?? 0) + step.amount * step.repeat);
  }
  const present = [...totals.keys()];
  const hardest = present.reduce((a, b) => (EFFORT_RANK[b] > EFFORT_RANK[a] ? b : a));
  const dominant = present.reduce((a, b) => ((totals.get(b) ?? 0) > (totals.get(a) ?? 0) ? b : a));
  // Demanding intervals define a session even when recovery takes more time.
  const focus =
    hardest === 'threshold' || hardest === 'hard'
      ? hardest
      : hardest === 'steady' && (totals.get('steady') ?? 0) >= (totals.get('easy') ?? 0) * 0.5
        ? 'steady'
        : dominant;
  const focused = paddles.filter((step) => step.effort === focus);
  const repeated = focused.find((step) => step.repeat > 1);
  const occurrences = focused.reduce((sum, step) => sum + step.repeat, 0);

  let detail: string;
  if (repeated && focused.every((step) => step.amount === repeated.amount && step.endsBy === repeated.endsBy)) {
    detail = `${occurrences} × ${draftLength(repeated)} ${focus}`;
  } else if (focused.length === 1 || focused.every((step) => step.endsBy === 'time')) {
    const first = focused[0];
    detail =
      focused.length === 1
        ? `${draftLength(first)} ${focus}`
        : `${draftLength({ ...first, amount: totals.get(focus) ?? first.amount })} ${focus}`;
  } else {
    detail = `${draftLength(focused[0])} ${focus}`;
  }

  const interval = occurrences > 1;
  const purpose =
    focus === 'easy'
      ? 'Easy recovery'
      : focus === 'steady'
        ? interval
          ? 'Steady aerobic intervals'
          : 'Steady endurance'
        : focus === 'threshold'
          ? interval
            ? 'Threshold intervals'
            : 'Threshold endurance'
          : interval
            ? 'Hard intervals'
            : 'Hard effort';

  let title = draft.title?.replace(/\s+/g, ' ').trim();
  if (title) {
    // A leading intensity should agree with the main set the athlete will perform.
    const leading = title.match(/^(easy|steady|threshold|hard)\b/i);
    if (leading && leading[1].toLowerCase() !== focus) {
      const rest = title.slice(leading[0].length).trim();
      const namesFocus = new RegExp(`\\b${focus}\\b`, 'i').test(rest);
      const actual = focus.charAt(0).toUpperCase() + focus.slice(1);
      const leadingEffort = leading[1].toLowerCase() as Exclude<AiEffort, 'rest'>;
      // Keep titles that accurately describe a mixed workout, such as steady endurance with hard finishes.
      if (!(namesFocus && totals.has(leadingEffort))) {
        title = namesFocus ? rest.charAt(0).toUpperCase() + rest.slice(1) : `${actual} ${rest}`.trim();
      }
    }
    const mentionsIntensity = new RegExp(`\\b${focus}\\b`, 'i').test(title);
    if (mentionsIntensity) return shortenName(title);
    const combined = `${title} · ${detail}`;
    if (combined.length <= WORKOUT_LIMITS.nameLength) return combined;
    const short = `${title} · ${focus}`;
    if (short.length <= WORKOUT_LIMITS.nameLength) return short;
    const suffix = ` · ${focus}`;
    return `${shortenName(title, WORKOUT_LIMITS.nameLength - suffix.length)}${suffix}`;
  }
  return shortenName(`${purpose} · ${detail}`);
}

function sizeErrors(draft: AiWorkoutDraft): WorkoutFormatError[] {
  const errors: WorkoutFormatError[] = [];
  if (draft.blocks.length < 1 || draft.blocks.length > AI_WORKOUT_LIMITS.blocks) {
    errors.push({
      path: 'blocks',
      message: `Must have 1 to ${AI_WORKOUT_LIMITS.blocks} blocks.`,
    });
  }
  draft.blocks.forEach((block, i) => {
    if (block.repeat < 1 || block.repeat > AI_WORKOUT_LIMITS.repeat) {
      errors.push({
        path: `blocks[${i}].repeat`,
        message: `Must be from 1 to ${AI_WORKOUT_LIMITS.repeat}.`,
      });
    }
    if (block.steps.length < 1 || block.steps.length > AI_WORKOUT_LIMITS.stepsPerBlock) {
      errors.push({
        path: `blocks[${i}].steps`,
        message: `Must have 1 to ${AI_WORKOUT_LIMITS.stepsPerBlock} steps.`,
      });
    }
  });
  return errors;
}

/**
 * Reads a model draft. Rejects strokes, manual ends, nested repeats, and extra fields
 * such as paces. Amounts are whole seconds or metres.
 */
export function parseAiDraft(input: unknown): { ok: true; draft: AiWorkoutDraft } | { ok: false; errors: WorkoutFormatError[] } {
  const errors: WorkoutFormatError[] = [];
  const fail = (path: string, message: string) => {
    errors.push({ path, message });
  };

  if (!isRecord(input)) {
    return { ok: false, errors: [{ path: '', message: 'Must be an object.' }] };
  }

  const why = typeof input.why === 'string' ? input.why.trim() : '';
  if (input.why != null && typeof input.why !== 'string') fail('why', 'Must be text.');
  else if (why.length > AI_WORKOUT_LIMITS.whyLength) {
    fail('why', `Must be ${AI_WORKOUT_LIMITS.whyLength} characters or fewer.`);
  }

  const rawBlocks = Array.isArray(input.blocks) ? input.blocks : [];
  if (!Array.isArray(input.blocks)) fail('blocks', 'Must be a list.');

  const blocks: AiDraftBlock[] = rawBlocks.map((raw, i) => {
    const block = isRecord(raw) ? raw : {};
    if ('blocks' in block || 'repeatBlocks' in block) {
      fail(`blocks[${i}]`, 'Repeats inside repeats are not allowed.');
    }
    const repeat = block.repeat;
    if (typeof repeat !== 'number' || !Number.isInteger(repeat)) {
      fail(`blocks[${i}].repeat`, 'Must be a whole number.');
    }
    const rawSteps = Array.isArray(block.steps) ? block.steps : [];
    if (!Array.isArray(block.steps)) fail(`blocks[${i}].steps`, 'Must be a list.');
    const steps: AiDraftStep[] = rawSteps.map((rawStep, j) => {
      const step = isRecord(rawStep) ? rawStep : {};
      const path = `blocks[${i}].steps[${j}]`;
      if ('blocks' in step || 'repeat' in step || 'steps' in step) {
        fail(path, 'Repeats inside repeats are not allowed.');
      }
      if (step.endsBy === 'strokes' || step.endsBy === 'manual') {
        fail(`${path}.endsBy`, 'Must be time or distance.');
      } else if (step.endsBy !== 'time' && step.endsBy !== 'distance') {
        fail(`${path}.endsBy`, 'Must be time or distance.');
      }
      if (!isEffort(step.effort)) fail(`${path}.effort`, 'Must be easy, steady, threshold, hard or rest.');
      if (step.effort === 'rest' && step.endsBy === 'distance') {
        fail(`${path}.endsBy`, 'A rest step must end by time.');
      }
      if (typeof step.amount !== 'number' || !Number.isInteger(step.amount) || step.amount < 1) {
        fail(`${path}.amount`, 'Must be a whole number of at least 1.');
      }
      if ('target' in step || 'pace' in step || 'secondsPer500m' in step) {
        fail(path, 'The model must not set a pace.');
      }
      return {
        effort: isEffort(step.effort) ? step.effort : 'easy',
        endsBy: step.endsBy === 'distance' ? 'distance' : 'time',
        amount: typeof step.amount === 'number' && Number.isInteger(step.amount) ? step.amount : 1,
      };
    });
    return {
      repeat: typeof repeat === 'number' && Number.isInteger(repeat) ? repeat : 1,
      steps,
    };
  });

  const title = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : '';
  const draft: AiWorkoutDraft = {
    blocks,
    why,
    ...(title ? { title: shortenName(title) } : {}),
  };
  errors.push(...sizeErrors(draft));
  if (!blocks.some((block) => block.steps.some((step) => step.effort !== 'rest'))) {
    fail('blocks', 'Must have at least one paddle step.');
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, draft };
}

export interface ConvertDraftOptions {
  id: string;
  thresholdPaceSecondsPer500m?: number | null;
  /** Distance steps may wait for the baseline test to set their pace. */
  allowPendingDistance?: boolean;
}

/** Turns a draft into a workout the existing validator, totals and load limits can check. */
export function convertAiDraft(input: unknown, options: ConvertDraftOptions): ConvertDraftResult {
  const parsed = parseAiDraft(input);
  if (!parsed.ok) return parsed;

  const blocks: WorkoutBlock[] = parsed.draft.blocks.map((block) => ({
    repeat: block.repeat,
    steps: block.steps.map((step) => toStep(step, options.thresholdPaceSecondsPer500m)),
  }));
  const unnamed: StructuredWorkout = {
    version: WORKOUT_FORMAT_VERSION,
    id: options.id,
    name: 'Workout',
    blocks,
    skipLastRest: true,
  };
  const named = { ...unnamed, name: aiDraftName(parsed.draft) };
  const checked = parseWorkout(named);
  if (!checked.ok) return checked;

  const totals = workoutTotals(checked.workout);
  if (totals.seconds == null && !options.allowPendingDistance) {
    return {
      ok: false,
      errors: [{ path: 'blocks', message: 'Must have a known length, so every step needs a pace or a time.' }],
    };
  }
  if (totals.seconds != null && totals.seconds > AI_WORKOUT_LIMITS.seconds) {
    return {
      ok: false,
      errors: [{ path: 'blocks', message: 'Must be 4 hours or shorter.' }],
    };
  }
  return { ok: true, workout: checked.workout, draft: parsed.draft };
}

/** Hardest paddle effort in the draft, used when pace bands are missing. */
export function draftIntensity(draft: AiWorkoutDraft): Exclude<AiEffort, 'rest'> {
  let hardest: Exclude<AiEffort, 'rest'> = 'easy';
  for (const block of draft.blocks) {
    for (const step of block.steps) {
      if (step.effort === 'rest') continue;
      if (EFFORT_RANK[step.effort] > EFFORT_RANK[hardest]) hardest = step.effort;
    }
  }
  return hardest;
}

/** True when the saved workout still matches the draft converted with these bands. */
export function workoutMatchesDraft(
  workout: StructuredWorkout,
  draft: AiWorkoutDraft,
  thresholdPaceSecondsPer500m?: number | null
): boolean {
  const converted = convertAiDraft(draft, {
    id: workout.id,
    thresholdPaceSecondsPer500m,
  });
  if (!converted.ok) return false;
  return (
    converted.workout.name === workout.name &&
    converted.workout.skipLastRest === workout.skipLastRest &&
    JSON.stringify(converted.workout.blocks) === JSON.stringify(workout.blocks)
  );
}
