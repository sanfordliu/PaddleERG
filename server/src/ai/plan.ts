import { randomUUID } from 'crypto';
import {
  checkLoadLimits,
  convertAiDraft,
  workoutTotals,
  type AiWorkoutDraft,
  type StructuredWorkout,
} from '@paddleerg/shared';
import { AccountError } from '../account/errors';
import { getAccountStore, GOAL_PLAN_KEY } from '../account/store';
import { writeGoalText, readGoalText } from './goalText';
import { intensityForDraft, loadWorkoutBuildContext } from './workoutContext';

export const PLAN_LIMITS = {
  sessions: 36,
  goal: 4000,
} as const;

export interface StoredPlanSession {
  id: string;
  draft: AiWorkoutDraft;
  workout: StructuredWorkout;
}

export interface StoredPlan {
  accepted: boolean;
  goal: string;
  weeks: number | null;
  daysPerWeek: number | null;
  sessions: StoredPlanSession[];
  nextIndex: number;
  thresholdPaceSecondsPer500m: number | null;
  /** A replacement for an accepted plan. The accepted plan stays active until this one is accepted. */
  pending?: StoredPlan;
}

export interface PlanSessionView {
  id: string;
  name: string;
  workout: StructuredWorkout;
  draft: AiWorkoutDraft;
}

export interface PlanMilestone {
  session: number;
  title: string;
  detail: string;
}

export interface PlanView {
  accepted: boolean;
  milestones: PlanMilestone[];
  goal: string;
  weeks: number | null;
  daysPerWeek: number | null;
  nextIndex: number;
  sessionCount: number;
  thresholdPaceSecondsPer500m: number | null;
  previousThresholdPaceSecondsPer500m: number | null;
  pacesUpdated: boolean;
  sessions: PlanSessionView[];
  version: number;
  updatedAt: number;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function wholeOrNull(value: unknown, min: number, max: number): number | null {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new AccountError(400, 'invalid_request', 'The plan is not valid');
  }
  return value;
}

function newSessionId(): string {
  return randomUUID().replace(/-/g, '');
}

function storedPlan(data: unknown, includePending = true): StoredPlan | null {
  const raw = asRecord(data);
  if (typeof raw.goal !== 'string' || !Array.isArray(raw.sessions) || raw.sessions.length === 0) return null;
  const sessions: StoredPlanSession[] = [];
  for (const item of raw.sessions) {
    const session = asRecord(item);
    if (typeof session.id !== 'string' || !session.draft || !session.workout) return null;
    sessions.push({
      id: session.id,
      draft: session.draft as AiWorkoutDraft,
      workout: session.workout as StructuredWorkout,
    });
  }
  const nextIndex =
    typeof raw.nextIndex === 'number' && Number.isInteger(raw.nextIndex)
      ? Math.max(0, Math.min(raw.nextIndex, sessions.length))
      : 0;
  const pending = includePending && raw.accepted === true && raw.pending ? storedPlan(raw.pending, false) : null;
  return {
    ...(pending ? { pending: { ...pending, accepted: false } } : {}),
    accepted: raw.accepted === true,
    goal: raw.goal,
    weeks: typeof raw.weeks === 'number' ? raw.weeks : null,
    daysPerWeek: typeof raw.daysPerWeek === 'number' ? raw.daysPerWeek : null,
    sessions,
    nextIndex,
    thresholdPaceSecondsPer500m:
      typeof raw.thresholdPaceSecondsPer500m === 'number' ? raw.thresholdPaceSecondsPer500m : null,
  };
}

/** Checkpoints spread across the plan, based on the workouts the athlete will complete. */
function milestonesOf(plan: StoredPlan): PlanMilestone[] {
  const count = plan.sessions.length;
  const points = [...new Set([Math.ceil(count / 3), Math.ceil((count * 2) / 3), count])].filter((point) => point > 0);
  return points.map((point, index) => {
    const session = plan.sessions[point - 1];
    const last = index === points.length - 1;
    return {
      session: point,
      title: last ? `Session ${point}: finish the plan` : `Session ${point}: ${index === 0 ? 'build a base' : 'build progress'}`,
      detail: last
        ? `Complete ${count === 1 ? 'this workout' : `all ${count} workouts`} and check your progress toward your goal.`
        : `Complete ${point} workouts. ${session.draft.why || session.workout.name}`,
    };
  });
}

function viewOf(
  plan: StoredPlan,
  version: number,
  updatedAt: number,
  pacesUpdated: boolean,
  previousThreshold: number | null
): PlanView {
  return {
    accepted: plan.accepted,
    milestones: milestonesOf(plan),
    goal: plan.goal,
    weeks: plan.weeks,
    daysPerWeek: plan.daysPerWeek,
    nextIndex: plan.nextIndex,
    sessionCount: plan.sessions.length,
    thresholdPaceSecondsPer500m: plan.thresholdPaceSecondsPer500m,
    previousThresholdPaceSecondsPer500m: previousThreshold,
    pacesUpdated,
    sessions: plan.sessions.map((session) => ({
      id: session.id,
      name: session.workout.name,
      workout: session.workout,
      draft: session.draft,
    })),
    version,
    updatedAt,
  };
}

/** Turns model drafts into named workouts. Code sets every pace from the current threshold. */
export async function convertPlanSessions(
  userId: string,
  sessions: { draft: unknown }[]
): Promise<{ sessions: StoredPlanSession[]; thresholdPaceSecondsPer500m: number | null }> {
  if (sessions.length < 1 || sessions.length > PLAN_LIMITS.sessions) {
    throw new AccountError(400, 'invalid_request', `A plan needs 1 to ${PLAN_LIMITS.sessions} workouts`);
  }
  const context = await loadWorkoutBuildContext(userId);
  const threshold = context.load.thresholdPaceSecondsPer500m ?? null;
  const converted: StoredPlanSession[] = [];
  for (const [index, session] of sessions.entries()) {
    const id = newSessionId();
    const result = convertAiDraft(session.draft, { id, thresholdPaceSecondsPer500m: threshold });
    if (!result.ok) {
      throw new AccountError(400, 'invalid_request', result.errors.map((error) => error.message).join(' '));
    }
    if (index === 0) {
      const load = checkLoadLimits(result.workout, {
        ...context.load,
        intensity: intensityForDraft(result.draft, threshold),
      });
      if (!load.ok) {
        const total = workoutTotals(result.workout).seconds;
        const duration = total == null ? '' : ` The first workout lasts ${Math.round((total / 60) * 100) / 100} minutes.`;
        throw new AccountError(400, 'invalid_request', load.violations.map((item) => item.message).join(' ') + duration);
      }
    }
    converted.push({ id, draft: result.draft, workout: result.workout });
  }
  return { sessions: converted, thresholdPaceSecondsPer500m: threshold };
}

function reconvert(plan: StoredPlan, threshold: number | null): StoredPlan {
  return {
    ...plan,
    thresholdPaceSecondsPer500m: threshold,
    sessions: plan.sessions.map((session) => {
      const result = convertAiDraft(session.draft, {
        id: session.id,
        thresholdPaceSecondsPer500m: threshold,
      });
      if (!result.ok) return session;
      return { ...session, workout: result.workout, draft: result.draft };
    }),
  };
}

async function readStored(userId: string): Promise<{ plan: StoredPlan; version: number; updatedAt: number } | null> {
  const doc = await getAccountStore().getJsonDocument(userId, GOAL_PLAN_KEY);
  if (!doc) return null;
  const plan = storedPlan(doc.data);
  if (!plan) return null;
  return { plan, version: doc.version, updatedAt: doc.updatedAt };
}

async function writeStored(userId: string, plan: StoredPlan, version: number | null) {
  const saved = await getAccountStore().putJsonDocument(userId, GOAL_PLAN_KEY, plan, version);
  return { version: saved.version, updatedAt: saved.updatedAt };
}

/** Saves a proposed plan. It is not shown on Home until the athlete accepts it. */
export async function writeProposedPlan(userId: string, input: unknown): Promise<PlanView> {
  const raw = asRecord(input);
  if (typeof raw.goal !== 'string' || !raw.goal.trim()) {
    throw new AccountError(400, 'invalid_request', 'Goal text is required');
  }
  const goal = raw.goal.trim().slice(0, PLAN_LIMITS.goal);
  const weeks = wholeOrNull(raw.weeks, 1, 52);
  const daysPerWeek = wholeOrNull(raw.daysPerWeek, 1, 7);
  const rawSessions = Array.isArray(raw.sessions) ? raw.sessions : [];
  const converted = await convertPlanSessions(
    userId,
    rawSessions.map((item) => ({ draft: asRecord(item).draft ?? item }))
  );
  const current = await readStored(userId);
  const plan: StoredPlan = {
    accepted: false,
    goal,
    weeks,
    daysPerWeek,
    sessions: converted.sessions,
    nextIndex: 0,
    thresholdPaceSecondsPer500m: converted.thresholdPaceSecondsPer500m,
  };
  const stored = current?.plan.accepted ? { ...current.plan, pending: plan } : plan;
  const saved = await writeStored(userId, stored, current?.version ?? null);
  return viewOf(plan, saved.version, saved.updatedAt, false, null);
}

export async function acceptPlan(userId: string): Promise<PlanView> {
  const current = await readStored(userId);
  if (!current) throw new AccountError(404, 'not_found', 'There is no plan to accept');
  const selected = current.plan.pending ?? current.plan;
  const plan = { ...selected, accepted: true, nextIndex: selected.accepted ? selected.nextIndex : 0 };
  const saved = await writeStored(userId, plan, current.version);
  const goal = await readGoalText(userId);
  await writeGoalText(userId, plan.goal, goal.version);
  return viewOf(plan, saved.version, saved.updatedAt, false, null);
}

export async function readAcceptedPlan(userId: string): Promise<PlanView | null> {
  const current = await readStored(userId);
  if (!current?.plan.accepted) return null;
  const context = await loadWorkoutBuildContext(userId);
  const threshold = context.load.thresholdPaceSecondsPer500m ?? null;
  if (threshold === current.plan.thresholdPaceSecondsPer500m) {
    return viewOf(current.plan, current.version, current.updatedAt, false, null);
  }
  const previous = current.plan.thresholdPaceSecondsPer500m;
  const updated = reconvert(current.plan, threshold);
  const saved = await writeStored(userId, updated, current.version);
  return viewOf(updated, saved.version, saved.updatedAt, true, previous);
}

export async function readPlanForCoach(userId: string): Promise<PlanView | null> {
  const current = await readStored(userId);
  if (!current) return null;
  return viewOf(current.plan.pending ?? current.plan, current.version, current.updatedAt, false, null);
}

export async function advancePlan(userId: string, sessionId: string): Promise<PlanView> {
  const current = await readStored(userId);
  if (!current?.plan.accepted) throw new AccountError(404, 'not_found', 'There is no accepted plan');
  const next = current.plan.sessions[current.plan.nextIndex];
  if (!next || next.id !== sessionId) {
    return viewOf(current.plan, current.version, current.updatedAt, false, null);
  }
  const plan = { ...current.plan, nextIndex: current.plan.nextIndex + 1 };
  const saved = await writeStored(userId, plan, current.version);
  return viewOf(plan, saved.version, saved.updatedAt, false, null);
}
