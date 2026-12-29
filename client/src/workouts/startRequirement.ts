import { expandWorkout, type StructuredWorkout } from './core/format';

export type StartBlock = 'session' | 'erg' | 'hr';

export const ERG_REQUIRED_NOTICE = 'ERG required';
export const HR_REQUIRED_NOTICE = 'HR required';

/** Free paddle has no steps, so it does not need the erg. */
export function workoutNeedsErg(workout: StructuredWorkout | null): boolean {
  if (!workout) return false;
  return expandWorkout(workout).some(
    (step) => step.end.type === 'distance' || step.end.type === 'strokes'
  );
}

/** Current workouts do not require a heart-rate monitor to start. */
export function workoutNeedsHr(_workout: StructuredWorkout | null): boolean {
  return false;
}

export function startBlock(options: {
  sessionBlocked: boolean;
  needsErg: boolean;
  needsHr: boolean;
  ergConnected: boolean;
  hrConnected: boolean;
}): StartBlock | null {
  if (options.sessionBlocked) return 'session';
  if (options.needsErg && !options.ergConnected) return 'erg';
  if (options.needsHr && !options.hrConnected) return 'hr';
  return null;
}

/** Tile notice for a blocked start. A missing erg wins over a missing heart-rate monitor. */
export function startNotice(block: StartBlock | null): string | undefined {
  if (block === 'erg') return ERG_REQUIRED_NOTICE;
  if (block === 'hr') return HR_REQUIRED_NOTICE;
  return undefined;
}
