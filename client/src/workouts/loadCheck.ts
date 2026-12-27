import {
  BEST_EFFORT_DURATIONS,
  BUILT_IN_WORKOUTS,
  builtInWorkout,
  checkLoadLimits,
  draftIntensity,
  workoutIntensity,
  type AiWorkoutDraft,
  type BestEffortDuration,
  type LoadCheck,
  type LoadContext,
  type LoadHistorySession,
  type StructuredWorkout,
  type WorkoutIntensity,
} from '@paddleerg/shared';
import type { AccountWorkout } from '@/src/account/types';

const DAY_MS = 86_400_000;

function isHard(workout: AccountWorkout, maxHr: number | null): boolean {
  const effort = workout.calculated && 'effort' in workout.calculated ? workout.calculated.effort : null;
  const seconds = effort?.activeSeconds ?? workout.summary.activeSeconds;
  if (!effort?.even || seconds < 600 || seconds > 3600) return false;
  if ((workout.effortRating ?? 0) >= 7) return true;
  return maxHr != null && effort.sustainedHr != null && effort.sustainedHr >= maxHr * 0.85;
}

export function loadHistoryFromAccount(
  workouts: readonly AccountWorkout[],
  now = Date.now(),
  maxHr: number | null = null
): LoadHistorySession[] {
  return workouts
    .filter(
      (workout) =>
        workout.summary.source === 'paddleerg' &&
        !workout.excludedFromBands &&
        workout.summary.startedAt >= now - 30 * DAY_MS
    )
    .map((workout) => ({
      startedAt: workout.summary.startedAt,
      activeSeconds: workout.summary.activeSeconds,
      distanceMeters: workout.summary.distanceMeters,
      hard: isHard(workout, maxHr),
    }));
}

export function usualStrokeRateFromAccount(workouts: readonly AccountWorkout[]): number | null {
  const rates = workouts
    .filter((workout) => workout.summary.source === 'paddleerg' && !workout.excludedFromBands)
    .map((workout) => workout.summary.averageStrokeRateSpm);
  const values = rates.filter((rate): rate is number => rate != null && rate >= 5 && rate <= 200);
  if (values.length === 0) return null;
  return Math.round((values.reduce((sum, rate) => sum + rate, 0) / values.length) * 10) / 10;
}

export function bestPacesFromAccount(
  workouts: readonly AccountWorkout[]
): Partial<Record<BestEffortDuration, number>> {
  const best: Partial<Record<BestEffortDuration, number>> = {};
  for (const workout of workouts) {
    const speeds =
      workout.calculated && 'effort' in workout.calculated ? workout.calculated.effort.bestSpeed : {};
    for (const duration of BEST_EFFORT_DURATIONS) {
      const speed = speeds[duration];
      if (speed == null || speed <= 0) continue;
      const pace = Math.round(500 / speed);
      if (best[duration] == null || pace < best[duration]!) best[duration] = pace;
    }
  }
  return best;
}

/**
 * Effort to declare when a saved workout has no readable pace.
 * Built-in copies and AI drafts carry their effort; handmade steps without a
 * pace stay unknown and the load check can warn.
 */
export function declaredIntensityForSave(
  workout: StructuredWorkout,
  options: {
    draft?: AiWorkoutDraft | null;
    thresholdPaceSecondsPer500m?: number | null;
    builtInIntensity?: WorkoutIntensity;
  } = {}
): WorkoutIntensity | undefined {
  if (workoutIntensity(workout, options.thresholdPaceSecondsPer500m) !== 'unknown') {
    return undefined;
  }
  if (options.draft) return draftIntensity(options.draft);
  if (options.builtInIntensity && options.builtInIntensity !== 'unknown') {
    return options.builtInIntensity;
  }
  const named = builtInWorkout(workout.id);
  if (named) return named.intensity;
  const sameBlocks = BUILT_IN_WORKOUTS.find(
    (entry) =>
      entry.workout.skipLastRest === workout.skipLastRest &&
      JSON.stringify(entry.workout.blocks) === JSON.stringify(workout.blocks)
  );
  return sameBlocks?.intensity;
}

export function checkEditedWorkout(
  workout: StructuredWorkout,
  context: Omit<LoadContext, 'now'> & { now?: number; intensity?: WorkoutIntensity }
): LoadCheck {
  return checkLoadLimits(workout, { now: Date.now(), ...context });
}
