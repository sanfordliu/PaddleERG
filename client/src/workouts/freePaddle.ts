/** Default workout: the athlete just starts paddling, with no steps or targets. */
export const FREE_PADDLE_NAME = 'Free paddle';

export type WorkoutScreenTab = 'workout' | 'workouts' | 'history';

export function isWorkoutScreenTab(value: unknown): value is WorkoutScreenTab {
  return value === 'workout' || value === 'workouts' || value === 'history';
}

export function workoutScreenHref(tab: WorkoutScreenTab = 'workout') {
  return tab === 'workout'
    ? ('/workout' as const)
    : ({ pathname: '/workout' as const, params: { tab } });
}
