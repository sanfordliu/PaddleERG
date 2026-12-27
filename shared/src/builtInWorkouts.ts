import { parseWorkout, type StructuredWorkout, type WorkoutStep } from './format';
import type { WorkoutIntensity } from './loadLimits';

export interface BuiltInWorkout {
  workout: StructuredWorkout;
  /** Effort used by the load limits when the steps have no pace target. */
  intensity: Exclude<WorkoutIntensity, 'unknown'>;
}

const paddle = (end: WorkoutStep['end']): WorkoutStep => ({ kind: 'paddle', end, target: null });
const rest = (seconds: number): WorkoutStep => ({
  kind: 'rest',
  end: { type: 'time', seconds },
  target: null,
});
const time = (seconds: number) => ({ type: 'time' as const, seconds });
const meters = (n: number) => ({ type: 'distance' as const, meters: n });

function builtIn(
  id: string,
  name: string,
  intensity: BuiltInWorkout['intensity'],
  blocks: StructuredWorkout['blocks']
): BuiltInWorkout {
  const parsed = parseWorkout({
    version: 1,
    id,
    name,
    blocks,
    skipLastRest: true,
  });
  if (!parsed.ok) {
    throw new Error(`Built-in workout ${id} is invalid: ${parsed.errors[0]?.message}`);
  }
  return { workout: parsed.workout, intensity };
}

/**
 * Workouts the app can offer without a saved library. Names are written here,
 * not by a model. None has a manual or stroke step, so each has a known load
 * once a pace is known; distance pieces without a pace still have a known distance.
 */
export const BUILT_IN_WORKOUTS: readonly BuiltInWorkout[] = [
  builtIn('builtin-easy-20', 'Easy 20 minutes', 'easy', [
    { repeat: 1, steps: [paddle(time(20 * 60))] },
  ]),
  builtIn('builtin-easy-30', 'Easy 30 minutes', 'easy', [
    { repeat: 1, steps: [paddle(time(30 * 60))] },
  ]),
  builtIn('builtin-steady-20', 'Steady 20 minutes', 'steady', [
    { repeat: 1, steps: [paddle(time(20 * 60))] },
  ]),
  builtIn('builtin-fives', '5 × 2:00', 'steady', [
    { repeat: 5, steps: [paddle(time(120)), rest(60)] },
  ]),
  builtIn('builtin-test-20', '20-minute test', 'hard', [
    { repeat: 1, steps: [paddle(time(5 * 60))] },
    { repeat: 1, steps: [paddle(time(10 * 60))] },
    { repeat: 1, steps: [paddle(time(5 * 60))] },
  ]),
  builtIn('builtin-4x500', '4 × 500 m', 'threshold', [
    { repeat: 4, steps: [paddle(meters(500)), rest(90)] },
  ]),
];

export function builtInWorkout(id: string): BuiltInWorkout | undefined {
  return BUILT_IN_WORKOUTS.find((entry) => entry.workout.id === id);
}

export function isBuiltInWorkoutId(id: string): boolean {
  return builtInWorkout(id) != null;
}
