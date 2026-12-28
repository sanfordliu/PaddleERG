import {
  expandWorkout,
  workoutTotals,
  WORKOUT_LIMITS,
  type StepEnd,
  type StepTarget,
  type StructuredWorkout,
  type WorkoutBlock,
  type WorkoutStep,
} from './format';
import type { AiWorkoutDraft } from '@paddleerg/shared';

export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function formatMeters(meters: number): string {
  return `${String(Math.round(meters)).replace(/\B(?=(\d{3})+$)/g, ',')} m`;
}

export function endLabel(end: StepEnd): string {
  switch (end.type) {
    case 'time':
      return formatClock(end.seconds);
    case 'distance':
      return formatMeters(end.meters);
    case 'strokes':
      return `${end.count} strokes`;
    case 'manual':
      return 'Until you tap';
  }
}

export function targetLabel(target: StepTarget): string {
  switch (target.type) {
    case 'pace':
      return formatClock(target.secondsPer500m);
    case 'power':
      return `${target.watts} W`;
    case 'strokeRate':
      return `${target.spm} SPM`;
  }
}

function stepLabel({ kind, end, target }: WorkoutStep): string {
  if (kind === 'rest') return end.type === 'manual' ? 'open rest' : `${endLabel(end)} rest`;
  const base = end.type === 'manual' ? 'open paddle' : endLabel(end);
  return target ? `${base} at ${targetLabel(target)}` : base;
}

function blockLabel({ repeat, steps }: WorkoutBlock): string {
  const inner = steps.map(stepLabel).join(', ');
  if (repeat === 1) return inner;
  return steps.length > 1 && steps.filter((s) => s.kind === 'paddle').length > 1
    ? `${repeat} × (${inner})`
    : `${repeat} × ${inner}`;
}

/** One-line description, such as "4 × 500 m at 2:30, 1:30 rest". */
export function workoutDescription(workout: Pick<StructuredWorkout, 'blocks'>): string {
  const text = workout.blocks.map(blockLabel).join(', then ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Describes each planned step with the intensity the coach chose. */
export function coachedWorkoutDescription(
  workout: Pick<StructuredWorkout, 'blocks' | 'coaching'>,
  draft?: Pick<AiWorkoutDraft, 'blocks'> | null
): string {
  const efforts =
    draft?.blocks.flatMap((block) => block.steps.map((step) => step.effort)) ??
    workout.coaching?.efforts;
  const count = workout.blocks.reduce((sum, block) => sum + block.steps.length, 0);
  if (!efforts || efforts.length !== count) return workoutDescription(workout);
  let index = 0;
  const text = workout.blocks
    .map((block) => {
      const inner = block.steps
        .map((step) => {
          const effort = efforts[index++];
          const length = endLabel(step.end);
          return length ? `${length} ${effort}` : effort;
        })
        .join(', ');
      if (block.repeat === 1) return inner;
      return block.steps.length > 1 ? `${block.repeat} × (${inner})` : `${block.repeat} × ${inner}`;
    })
    .join(', then ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Name for a workout the athlete did not name, from its paddle steps. */
export function suggestedName(workout: Pick<StructuredWorkout, 'blocks'>): string {
  const paddles = workout.blocks
    .map((b) => ({ ...b, steps: b.steps.filter((s) => s.kind === 'paddle') }))
    .filter((b) => b.steps.length > 0);
  const name = workoutDescription({ blocks: paddles });
  return name.length > WORKOUT_LIMITS.nameLength
    ? `${name.slice(0, WORKOUT_LIMITS.nameLength - 1).trimEnd()}…`
    : name || 'Workout';
}

/** Planned length and paddling, such as "18:00, 10:00 paddling" or "About 14:30, 2,000 m". */
export function totalsDetail(workout: Pick<StructuredWorkout, 'blocks' | 'skipLastRest'>): string {
  const t = workoutTotals(workout);
  if (t.seconds == null) return totalsLabel(workout);
  const time = `${t.secondsEstimated ? 'About ' : ''}${formatClock(t.seconds)}`;
  if (t.paddleMeters != null) {
    return `${time}, ${t.paddleMetersEstimated ? 'about ' : ''}${formatMeters(t.paddleMeters)}`;
  }
  return t.paddleSeconds === t.seconds || t.paddleSeconds == null
    ? time
    : `${time}, ${formatClock(t.paddleSeconds)} paddling`;
}

/** Planned length, such as "18:00 total" or "About 14:30, 2,000 m paddling". */
export function totalsLabel(workout: Pick<StructuredWorkout, 'blocks' | 'skipLastRest'>): string {
  const t = workoutTotals(workout);
  const parts: string[] = [];
  if (t.seconds != null) {
    parts.push(t.secondsEstimated ? `About ${formatClock(t.seconds)}` : `${formatClock(t.seconds)} total`);
  }
  if (t.paddleMeters != null && !t.paddleMetersEstimated) {
    parts.push(`${formatMeters(t.paddleMeters)} paddling`);
  }
  if (parts.length > 0) return parts.join(', ');
  const steps = expandWorkout(workout).length;
  return `${steps} ${steps === 1 ? 'step' : 'steps'}`;
}
