import type { StructuredWorkout, WorkoutBlock, WorkoutStep } from '../format';

export const paddle = (
  end: WorkoutStep['end'],
  target: WorkoutStep['target'] = null
): WorkoutStep => ({
  kind: 'paddle',
  end,
  target,
});
export const rest = (end: WorkoutStep['end']): WorkoutStep => ({ kind: 'rest', end, target: null });
export const seconds = (n: number) => ({ type: 'time' as const, seconds: n });
export const meters = (n: number) => ({ type: 'distance' as const, meters: n });
export const strokes = (n: number) => ({ type: 'strokes' as const, count: n });
export const manual = { type: 'manual' as const };

export function workout(blocks: WorkoutBlock[], skipLastRest = true): StructuredWorkout {
  return { version: 1, id: 'w1', name: 'Test', blocks, skipLastRest };
}
