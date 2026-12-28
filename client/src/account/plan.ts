import {
  convertAiDraft,
  type AiWorkoutDraft,
  type Baseline,
  type BaselineSport,
  type StructuredWorkout,
} from '@paddleerg/shared';

export interface PlanSession {
  id: string;
  name: string;
  workout: StructuredWorkout;
  draft: AiWorkoutDraft;
  availableSeconds?: number;
}

export interface PlanState {
  accepted: boolean;
  milestones?: { session: number; title: string; detail: string }[];
  goal: string;
  trainingPlan?: string;
  weeks: number | null;
  daysPerWeek: number | null;
  nextIndex: number;
  sessionCount: number;
  thresholdPaceSecondsPer500m: number | null;
  previousThresholdPaceSecondsPer500m: number | null;
  pacesUpdated: boolean;
  sessions: PlanSession[];
  version: number;
  updatedAt: number;
  sport?: BaselineSport;
  baseline?: Baseline | null;
  skippedBaseline?: boolean;
}

export function nextPlanSession(plan: PlanState | null): PlanSession | null {
  if (!plan?.accepted) return null;
  return plan.sessions[plan.nextIndex] ?? null;
}

/** Sessions after the next one, for the Home plan card. */
export function laterPlanSessions(plan: PlanState | null, count = 2): PlanSession[] {
  if (!plan?.accepted) return [];
  return plan.sessions.slice(plan.nextIndex + 1, plan.nextIndex + 1 + count);
}

/** First paddle pace on a converted plan workout, in seconds per 500 m. */
export function planSessionPace(workout: StructuredWorkout): number | null {
  for (const block of workout.blocks) {
    for (const step of block.steps) {
      if (step.kind === 'paddle' && step.target?.type === 'pace') return step.target.secondsPer500m;
    }
  }
  return null;
}

/** Rebuilds a plan session with the previous threshold, using the same draft conversion as today. */
export function previousPlanWorkout(
  session: PlanSession,
  previousThresholdPaceSecondsPer500m: number | null
): StructuredWorkout | null {
  const converted = convertAiDraft(session.draft, {
    id: session.id,
    thresholdPaceSecondsPer500m: previousThresholdPaceSecondsPer500m,
  });
  return converted.ok ? converted.workout : null;
}
