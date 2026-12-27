import { BUILT_IN_WORKOUTS, builtInWorkout, isBuiltInWorkoutId } from '../builtInWorkouts';
import { parseWorkout, workoutTotals } from '../format';
import { checkLoadLimits } from '../loadLimits';

test('every built-in workout passes the format validator', () => {
  expect(BUILT_IN_WORKOUTS.length).toBeGreaterThanOrEqual(4);
  const ids = new Set<string>();
  for (const entry of BUILT_IN_WORKOUTS) {
    expect(parseWorkout(entry.workout)).toEqual({ ok: true, workout: entry.workout });
    expect(entry.workout.id.startsWith('builtin-')).toBe(true);
    expect(ids.has(entry.workout.id)).toBe(false);
    ids.add(entry.workout.id);
    for (const block of entry.workout.blocks) {
      for (const step of block.steps) {
        expect(step.end.type === 'time' || step.end.type === 'distance').toBe(true);
      }
    }
  }
});

test('looks up built-in workouts by id', () => {
  expect(builtInWorkout('builtin-easy-20')?.workout.name).toBe('Easy 20 minutes');
  expect(isBuiltInWorkoutId('builtin-easy-20')).toBe(true);
  expect(isBuiltInWorkoutId('w1')).toBe(false);
  expect(builtInWorkout('missing')).toBeUndefined();
});

test('easy built-in workouts fit a new user', () => {
  const easy = BUILT_IN_WORKOUTS.filter((entry) => entry.intensity === 'easy');
  expect(easy.length).toBeGreaterThan(0);
  for (const entry of easy) {
    expect(workoutTotals(entry.workout).seconds).not.toBeNull();
    expect(
      checkLoadLimits(entry.workout, {
        now: Date.now(),
        history: [],
        intensity: entry.intensity,
      }).ok
    ).toBe(true);
  }
});
