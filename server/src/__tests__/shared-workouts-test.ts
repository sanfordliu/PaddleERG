import {
  BUILT_IN_WORKOUTS,
  checkLoadLimits,
  parseWorkout,
  workoutTotals,
} from '@paddleerg/shared';

test('the server can validate a shared workout and apply load limits', () => {
  const easy = BUILT_IN_WORKOUTS.find((entry) => entry.workout.id === 'builtin-easy-20');
  expect(easy).toBeDefined();
  expect(parseWorkout(easy!.workout).ok).toBe(true);
  expect(workoutTotals(easy!.workout).seconds).toBe(20 * 60);
  expect(
    checkLoadLimits(easy!.workout, {
      now: Date.now(),
      history: [],
      intensity: easy!.intensity,
    }).ok
  ).toBe(true);
});
