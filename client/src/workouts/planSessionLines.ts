import { isBaselineTest } from '@paddleerg/shared';
import type { PlanSession } from '@/src/account/plan';
import { totalsLabel, workoutDescription } from '@/src/workouts/core/labels';

/** Name-adjacent lines for a plan tile: step summary and total. */
export function planSessionLines(session: PlanSession): string[] {
  if (isBaselineTest(session.workout)) {
    return [
      session.workout.coaching?.test === 'beginner'
        ? 'Warm-up, three progressive stages, cool-down'
        : 'Warm-up, 4-minute best effort, cool-down',
      totalsLabel(session.workout),
    ];
  }
  return [workoutDescription(session.workout), totalsLabel(session.workout)];
}
