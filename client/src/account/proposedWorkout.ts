import type { StructuredWorkout } from '@paddleerg/shared';

export interface ProposedWorkout {
  id: string;
  name: string;
  why: string | null;
  workout: StructuredWorkout;
  thresholdPaceSecondsPer500m: number | null;
}
