export type HomeTab = 'plan' | 'workouts' | 'log';

/** Tab named in the URL, or null when Home should choose. */
export function requestedHomeTab(value: unknown): HomeTab | null {
  const tab = Array.isArray(value) ? value[0] : value;
  return tab === 'plan' || tab === 'workouts' || tab === 'log' ? tab : null;
}

/** Home opens on Plan when a plan is running, otherwise on Workouts. */
export function defaultHomeTab(hasPlan: boolean): HomeTab {
  return hasPlan ? 'plan' : 'workouts';
}
