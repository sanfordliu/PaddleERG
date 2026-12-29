import { randomUUID } from 'crypto';
import {
  AI_WORKOUT_LIMITS,
  aiDraftName,
  allBaselineTargets,
  baselineTargets,
  baselineWorkout,
  BASELINE_MIN_SECONDS,
  checkLoadLimits,
  convertAiDraft,
  draftIntensity,
  isBaselineSport,
  nextRetestAt,
  thresholdPaceOf,
  workoutTotals,
  type AiWorkoutDraft,
  type Baseline,
  type BaselineProtocol,
  type BaselineSport,
  type StructuredWorkout,
} from '@paddleerg/shared';
import { AccountError } from '../account/errors';
import {
  getAccountStore,
  GOAL_PLAN_KEY,
  GOAL_PLANS_KEY,
  GOAL_PROPOSAL_KEY,
  goalPlanDocumentKey,
  PROFILE_KEY,
} from '../account/store';
import { readBaselineState, recentBaseline, refreshBaselines } from './baseline';
import { writeGoalText, readGoalText } from './goalText';
import { fitWorkoutToTime } from './fitDuration';
import {
  intensityForDraft,
  loadWorkoutBuildContext,
  type WorkoutBuildContext,
} from './workoutContext';

const MAX_PLAN_WEEKS = 104;

export const PLAN_LIMITS = {
  weeks: MAX_PLAN_WEEKS,
  sessions: MAX_PLAN_WEEKS * 7,
  goal: 4000,
  savedPlans: 8,
} as const;

export type PlanChatTarget = { mode: 'legacy' } | { mode: 'new' } | { mode: 'edit'; planId: string };

interface PlansIndex {
  activeId: string | null;
  ids: string[];
}

interface PlanProposal {
  kind: 'new' | 'edit';
  planId?: string;
  plan: StoredPlan;
}

export interface SavedPlanSummary {
  id: string;
  goal: string;
  trainingPlan?: string;
  weeks: number | null;
  daysPerWeek: number | null;
  nextIndex: number;
  sessionCount: number;
  accepted: boolean;
  active: boolean;
  updatedAt: number;
}

export interface StoredPlanSession {
  id: string;
  draft: AiWorkoutDraft;
  workout: StructuredWorkout;
  /** Training workout that a baseline test replaced, restored when the athlete skips the test. */
  original?: AiWorkoutDraft;
  /** Training workout made easy for recovery or to prepare for a test. */
  beforeEasy?: AiWorkoutDraft;
  /** Total time the athlete has for this workout, including warm-up and cool-down. */
  availableSeconds?: number;
}

export interface StoredPlan {
  id?: string;
  accepted: boolean;
  goal: string;
  /** The coach's overview of the training phases. */
  trainingPlan?: string;
  weeks: number | null;
  daysPerWeek: number | null;
  sessions: StoredPlanSession[];
  nextIndex: number;
  thresholdPaceSecondsPer500m: number | null;
  /** Sport and baseline revision of plans that use baseline testing. */
  sport?: BaselineSport;
  baselineRevision?: string;
  skippedBaseline?: boolean;
  /** An older baseline that this plan does not use until the athlete completes a new test. */
  staleBaseline?: string;
  /** After skipping a due retest, wait before scheduling another one. */
  deferredRetestUntil?: number;
  /** A replacement for an accepted plan. The accepted plan stays active until this one is accepted. */
  pending?: StoredPlan;
}

export interface PlanSessionView {
  id: string;
  name: string;
  workout: StructuredWorkout;
  draft: AiWorkoutDraft;
  availableSeconds?: number;
}

export interface PlanMilestone {
  session: number;
  title: string;
  detail: string;
}

export interface PlanView {
  id?: string;
  accepted: boolean;
  milestones: PlanMilestone[];
  goal: string;
  trainingPlan?: string;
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
  sport?: BaselineSport;
  baseline?: Baseline | null;
  skippedBaseline?: boolean;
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
      ...(session.original ? { original: session.original as AiWorkoutDraft } : {}),
      ...(session.beforeEasy ? { beforeEasy: session.beforeEasy as AiWorkoutDraft } : {}),
      ...(typeof session.availableSeconds === 'number'
        ? { availableSeconds: session.availableSeconds }
        : {}),
    });
  }
  const nextIndex =
    typeof raw.nextIndex === 'number' && Number.isInteger(raw.nextIndex)
      ? Math.max(0, Math.min(raw.nextIndex, sessions.length))
      : 0;
  const pending = includePending && raw.accepted === true && raw.pending ? storedPlan(raw.pending, false) : null;
  return {
    ...(pending ? { pending: { ...pending, accepted: false } } : {}),
    ...(typeof raw.id === 'string' && raw.id ? { id: raw.id } : {}),
    accepted: raw.accepted === true,
    goal: raw.goal,
    ...(typeof raw.trainingPlan === 'string' ? { trainingPlan: raw.trainingPlan } : {}),
    weeks: typeof raw.weeks === 'number' ? raw.weeks : null,
    daysPerWeek: typeof raw.daysPerWeek === 'number' ? raw.daysPerWeek : null,
    sessions,
    nextIndex,
    thresholdPaceSecondsPer500m:
      typeof raw.thresholdPaceSecondsPer500m === 'number' ? raw.thresholdPaceSecondsPer500m : null,
    ...(isBaselineSport(raw.sport) ? { sport: raw.sport } : {}),
    ...(typeof raw.baselineRevision === 'string' ? { baselineRevision: raw.baselineRevision } : {}),
    ...(raw.skippedBaseline === true ? { skippedBaseline: true } : {}),
    ...(typeof raw.staleBaseline === 'string' ? { staleBaseline: raw.staleBaseline } : {}),
    ...(typeof raw.deferredRetestUntil === 'number'
      ? { deferredRetestUntil: raw.deferredRetestUntil }
      : {}),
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
  previousThreshold: number | null,
  baseline?: Baseline | null
): PlanView {
  return {
    ...(plan.id ? { id: plan.id } : {}),
    accepted: plan.accepted,
    milestones: milestonesOf(plan),
    goal: plan.goal,
    ...(plan.trainingPlan ? { trainingPlan: plan.trainingPlan } : {}),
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
      ...(session.availableSeconds != null ? { availableSeconds: session.availableSeconds } : {}),
    })),
    version,
    updatedAt,
    ...(plan.sport
      ? {
          sport: plan.sport,
          ...(baseline !== undefined ? { baseline } : {}),
          skippedBaseline: plan.skippedBaseline === true,
        }
      : {}),
  };
}

function revisionOf(baseline: Baseline | null | undefined): string {
  if (!baseline) return 'none';
  return JSON.stringify([
    baseline.workoutId,
    baseline.protocol,
    baseline.thresholdSpeed,
    baseline.powerWatts,
    baseline.easySpm,
    baseline.testSpm,
    baseline.spmAdjustments,
  ]);
}

/** Converts a training session for a plan tied to a sport. */
function personalizedSession(
  session: StoredPlanSession,
  sport: BaselineSport,
  baseline: Baseline | null
): StoredPlanSession {
  if (session.workout.coaching?.test) return session;
  const threshold = baseline ? thresholdPaceOf(baseline) : null;
  const result = convertAiDraft(session.draft, {
    id: session.id,
    thresholdPaceSecondsPer500m: threshold,
    allowPendingDistance: true,
  });
  if (!result.ok) return session;
  const targets = baseline ? allBaselineTargets(baseline) : {};
  const workout: StructuredWorkout = {
    ...result.workout,
    blocks: result.workout.blocks.map((block, b) => ({
      ...block,
      steps: block.steps.map((step, s) => {
        const effort = result.draft.blocks[b].steps[s].effort;
        if (effort === 'rest') return step;
        const target = baseline ? baselineTargets(baseline, effort) : null;
        return {
          ...step,
          target: target ? { type: 'pace' as const, secondsPer500m: target.planPace } : null,
        };
      }),
    })),
    coaching: {
      sport,
      efforts: result.draft.blocks.flatMap((block) => block.steps.map((step) => step.effort)),
      ...(baseline ? { targets } : {}),
    },
  };
  // Name the workout from the targets actually assigned, especially for beginners.
  if (baseline?.protocol === 'beginner') workout.name = aiDraftName(result.draft);
  return { ...session, draft: result.draft, workout };
}

function testSession(
  session: StoredPlanSession,
  protocol: BaselineProtocol,
  sport: BaselineSport,
  retest: boolean
): StoredPlanSession {
  const workout = baselineWorkout(session.id, protocol, sport, retest, session.availableSeconds);
  const draft: AiWorkoutDraft = {
    blocks: [
      {
        repeat: 1,
        steps: workout.blocks[0].steps.map((step, index) => ({
          effort:
            step.kind === 'rest'
              ? 'rest'
              : protocol === 'standard' && index === 3
                ? 'hard'
                : protocol === 'beginner' && (index === 3 || index === 5)
                  ? 'steady'
                  : 'easy',
          endsBy: 'time',
          amount: step.end.type === 'time' ? step.end.seconds : 60,
        })),
      },
    ],
    why:
      protocol === 'beginner'
        ? 'A gentle, progressive workout that sets your initial easy and steady targets.'
        : retest
          ? 'Warm up easily, then repeat the 4-minute best effort to update your training targets. Finish with easy paddling to recover while practising relaxed technique.'
          : 'Warm up easily, then paddle a 4-minute best effort to set your pace, power, stroke rate and heart-rate targets. Finish with easy paddling to recover while practising relaxed technique.',
  };
  return {
    id: session.id,
    draft,
    workout,
    original: session.original ?? session.beforeEasy ?? session.draft,
    ...(session.availableSeconds != null ? { availableSeconds: session.availableSeconds } : {}),
  };
}

function easySession(
  session: StoredPlanSession,
  sport: BaselineSport,
  baseline: Baseline | null,
  why: string
): StoredPlanSession {
  if (session.workout.coaching?.test) return session;
  if (draftIntensity(session.draft) === 'easy') {
    const seconds = workoutTotals(session.workout).seconds;
    if (session.availableSeconds != null && seconds === session.availableSeconds) return session;
    if (session.availableSeconds == null && seconds != null && seconds <= 30 * 60) return session;
  }
  if (session.availableSeconds != null) {
    const total = session.availableSeconds;
    const warmUp = Math.min(5 * 60, Math.floor(total / 6));
    const coolDown = Math.min(5 * 60, Math.floor(total / 6));
    const steps: AiWorkoutDraft['blocks'][number]['steps'] =
      warmUp > 0
        ? [
            { effort: 'easy', endsBy: 'time', amount: warmUp },
            { effort: 'easy', endsBy: 'time', amount: total - warmUp - coolDown },
            { effort: 'easy', endsBy: 'time', amount: coolDown },
          ]
        : [{ effort: 'easy', endsBy: 'time', amount: total }];
    return personalizedSession(
      {
        ...session,
        draft: { blocks: [{ repeat: 1, steps }], why, title: 'Easy recovery and technique' },
        beforeEasy: session.beforeEasy ?? session.draft,
      },
      sport,
      baseline
    );
  }
  const draft: AiWorkoutDraft = {
    blocks: [
      {
        repeat: 1,
        steps: [{ effort: 'easy', endsBy: 'time', amount: 15 * 60 }],
      },
    ],
    why,
  };
  return personalizedSession(
    { ...session, draft, beforeEasy: session.beforeEasy ?? session.draft },
    sport,
    baseline
  );
}

function restoreTraining(
  session: StoredPlanSession,
  sport: BaselineSport,
  baseline: Baseline | null
): StoredPlanSession {
  const draft = session.original ?? session.beforeEasy;
  if (!draft) return personalizedSession(session, sport, baseline);
  const result = convertAiDraft(draft, {
    id: session.id,
    thresholdPaceSecondsPer500m: baseline ? thresholdPaceOf(baseline) : null,
    allowPendingDistance: true,
  });
  if (!result.ok) return session;
  return personalizedSession(
    {
      id: session.id,
      draft: result.draft,
      workout: result.workout,
      ...(session.availableSeconds != null ? { availableSeconds: session.availableSeconds } : {}),
    },
    sport,
    baseline
  );
}

async function athleteTesting(
  userId: string,
  context: WorkoutBuildContext
): Promise<{ beginner: boolean; experiencedEnough: boolean }> {
  const profileDoc = await getAccountStore().getJsonDocument(userId, PROFILE_KEY);
  const profile = asRecord(asRecord(profileDoc?.data).profile);
  return {
    beginner: profile.fitnessLevel === 'beginner',
    experiencedEnough: context.load.history.length >= 3,
  };
}

function protocolFor(
  athlete: { beginner: boolean; experiencedEnough: boolean },
  baseline: Baseline | null | undefined
): BaselineProtocol {
  if (baseline?.protocol === 'standard') return 'standard';
  if (athlete.beginner || baseline?.protocol === 'beginner') {
    return athlete.experiencedEnough && baseline != null ? 'standard' : 'beginner';
  }
  return 'standard';
}

/** Turns model drafts into named workouts. Code sets every pace from the current threshold. */
export async function convertPlanSessions(
  userId: string,
  sessions: { draft: unknown; availableSeconds?: number }[],
  options: { allowPendingDistance?: boolean; fitDuration?: boolean } = {}
): Promise<{
  sessions: StoredPlanSession[];
  thresholdPaceSecondsPer500m: number | null;
}> {
  if (sessions.length < 1 || sessions.length > PLAN_LIMITS.sessions) {
    throw new AccountError(400, 'invalid_request', `A plan needs 1 to ${PLAN_LIMITS.sessions} workouts`);
  }
  const context = await loadWorkoutBuildContext(userId);
  const threshold = context.load.thresholdPaceSecondsPer500m ?? null;
  const converted: StoredPlanSession[] = [];
  for (const [index, session] of sessions.entries()) {
    const id = newSessionId();
    let result = convertAiDraft(session.draft, {
      id,
      thresholdPaceSecondsPer500m: threshold,
      allowPendingDistance: options.allowPendingDistance,
    });
    if (!result.ok) {
      throw new AccountError(400, 'invalid_request', result.errors.map((error) => error.message).join(' '));
    }
    if (options.fitDuration && session.availableSeconds != null) {
      const fitted = fitWorkoutToTime(result.draft, result.workout, session.availableSeconds, threshold);
      if (fitted) result = fitted;
    }
    // Proposed plans check the actual first workout after adding the baseline test.
    if (index === 0 && !options.fitDuration) {
      const load = checkLoadLimits(result.workout, {
        ...context.load,
        athleteChosenDuration: session.availableSeconds != null,
        intensity: intensityForDraft(result.draft, threshold),
      });
      if (!load.ok) {
        const total = workoutTotals(result.workout).seconds;
        const duration = total == null ? '' : ` The first workout lasts ${Math.round((total / 60) * 100) / 100} minutes.`;
        throw new AccountError(400, 'invalid_request', load.violations.map((item) => item.message).join(' ') + duration);
      }
    }
    converted.push({
      id,
      draft: result.draft,
      workout: result.workout,
      ...(session.availableSeconds != null ? { availableSeconds: session.availableSeconds } : {}),
    });
  }
  return { sessions: converted, thresholdPaceSecondsPer500m: threshold };
}

function reconvert(plan: StoredPlan, threshold: number | null): StoredPlan {
  return {
    ...plan,
    thresholdPaceSecondsPer500m: threshold,
    sessions: plan.sessions.map((session, index) => {
      if (plan.accepted && index < plan.nextIndex) return session;
      const result = convertAiDraft(session.draft, {
        id: session.id,
        thresholdPaceSecondsPer500m: threshold,
      });
      if (!result.ok) return session;
      return { ...session, workout: result.workout, draft: result.draft };
    }),
  };
}

/** The first session from this point with enough time for a baseline test. */
function findRetest(sessions: StoredPlanSession[], from: number): number {
  for (let i = from; i < sessions.length; i++) {
    const available = sessions[i].availableSeconds;
    if (available == null || available >= BASELINE_MIN_SECONDS) return i;
  }
  return -1;
}

/** Updates remaining sessions from the plan's own sport. Completed sessions keep their targets. */
function planBaseline(plan: StoredPlan, baseline: Baseline | null | undefined): Baseline | null {
  if (!baseline) return null;
  return plan.staleBaseline === baseline.workoutId ? null : baseline;
}

function refreshBaselinePlan(
  plan: StoredPlan,
  saved: Baseline | null,
  protocol: BaselineProtocol,
  now: number
): StoredPlan {
  if (!plan.sport) return plan;
  const baseline = planBaseline(plan, saved);
  const sport = plan.sport;
  const revision = revisionOf(baseline);
  let sessions = plan.sessions;
  const threshold = baseline ? thresholdPaceOf(baseline) : null;
  const start = plan.accepted ? plan.nextIndex : 0;

  if (revision !== plan.baselineRevision) {
    sessions = sessions.map((session, index) =>
      index < start ? session : personalizedSession(session, sport, baseline)
    );
  }

  // A retest becomes due after four calendar weeks, even if the athlete trained less often.
  if (
    plan.accepted &&
    baseline &&
    now >= nextRetestAt(baseline) &&
    now >= (plan.deferredRetestUntil ?? 0) &&
    start < sessions.length
  ) {
    const next = sessions[start];
    const tooShort = next.availableSeconds != null && next.availableSeconds < BASELINE_MIN_SECONDS;
    const laterTest =
      tooShort &&
      sessions[findRetest(sessions, start + 1)]?.workout.coaching?.test != null;
    if (!next.workout.coaching?.test && !laterTest) {
      sessions = [...sessions];
      const previous = start > 0 ? sessions[start - 1] : null;
      const previousHard =
        previous != null &&
        (previous.workout.coaching?.test === 'standard' ||
          ['threshold', 'hard'].includes(draftIntensity(previous.draft)));
      if (previousHard && start + 1 < sessions.length) {
        sessions[start] = easySession(next, sport, baseline, 'An easy workout before your retest.');
        const retest = findRetest(sessions, start + 1);
        if (retest >= 0) sessions[retest] = testSession(sessions[retest], protocol, sport, true);
      } else {
        const retest = findRetest(sessions, start);
        if (retest >= 0) sessions[retest] = testSession(sessions[retest], protocol, sport, true);
      }
    }
  }

  return {
    ...plan,
    sessions,
    thresholdPaceSecondsPer500m: threshold,
    baselineRevision: revision,
  };
}

function newPlanId(): string {
  return randomUUID().replace(/-/g, '');
}

function plansIndex(data: unknown): PlansIndex | null {
  const raw = asRecord(data);
  if (!Array.isArray(raw.ids) || raw.ids.some((id) => typeof id !== 'string' || !id)) return null;
  const ids = raw.ids as string[];
  const activeId = typeof raw.activeId === 'string' && ids.includes(raw.activeId) ? raw.activeId : null;
  return { activeId, ids };
}

function summaryOf(id: string, plan: StoredPlan, updatedAt: number, active: boolean): SavedPlanSummary {
  return {
    id,
    goal: plan.goal,
    ...(plan.trainingPlan ? { trainingPlan: plan.trainingPlan } : {}),
    weeks: plan.weeks,
    daysPerWeek: plan.daysPerWeek,
    nextIndex: plan.nextIndex,
    sessionCount: plan.sessions.length,
    accepted: plan.accepted,
    active,
    updatedAt,
  };
}

async function readIndex(userId: string): Promise<{ index: PlansIndex; version: number } | null> {
  const doc = await getAccountStore().getJsonDocument(userId, GOAL_PLANS_KEY);
  if (!doc) return null;
  const index = plansIndex(doc.data);
  if (!index) return null;
  return { index, version: doc.version };
}

async function writeIndex(userId: string, index: PlansIndex, version: number | null) {
  return getAccountStore().putJsonDocument(userId, GOAL_PLANS_KEY, index, version);
}

async function readPlanDocument(
  userId: string,
  id: string
): Promise<{ plan: StoredPlan; version: number; updatedAt: number } | null> {
  const doc = await getAccountStore().getJsonDocument(userId, goalPlanDocumentKey(id));
  if (!doc) return null;
  const plan = storedPlan(doc.data);
  if (!plan) return null;
  return { plan: { ...plan, id }, version: doc.version, updatedAt: doc.updatedAt };
}

async function writePlanDocument(userId: string, id: string, plan: StoredPlan, version: number | null) {
  return getAccountStore().putJsonDocument(userId, goalPlanDocumentKey(id), { ...plan, id }, version);
}

async function readProposal(userId: string): Promise<{ proposal: PlanProposal; version: number } | null> {
  const doc = await getAccountStore().getJsonDocument(userId, GOAL_PROPOSAL_KEY);
  if (!doc) return null;
  const raw = asRecord(doc.data);
  const plan = storedPlan(raw.plan, false);
  if (!plan || (raw.kind !== 'new' && raw.kind !== 'edit')) return null;
  return {
    proposal: {
      kind: raw.kind,
      ...(typeof raw.planId === 'string' ? { planId: raw.planId } : {}),
      plan,
    },
    version: doc.version,
  };
}

async function writeProposal(userId: string, proposal: PlanProposal, version: number | null) {
  return getAccountStore().putJsonDocument(userId, GOAL_PROPOSAL_KEY, proposal, version);
}

async function clearProposal(userId: string) {
  const current = await getAccountStore().getJsonDocument(userId, GOAL_PROPOSAL_KEY);
  if (current) await getAccountStore().deleteDocument(userId, GOAL_PROPOSAL_KEY);
}

/** Copies a legacy single GOALS#plan into the saved-plan index. */
async function ensurePlansIndex(userId: string): Promise<PlansIndex> {
  const existing = await readIndex(userId);
  if (existing) return existing.index;
  const legacy = await getAccountStore().getJsonDocument(userId, GOAL_PLAN_KEY);
  const plan = legacy ? storedPlan(legacy.data) : null;
  if (plan?.accepted) {
    const id = plan.id ?? newPlanId();
    const stored = { ...plan, id };
    if (!plan.id) {
      await getAccountStore().putJsonDocument(userId, GOAL_PLAN_KEY, stored, legacy!.version);
    }
    const archived = await readPlanDocument(userId, id);
    await writePlanDocument(userId, id, stored, archived?.version ?? null);
    const index = { activeId: id, ids: [id] };
    try {
      await writeIndex(userId, index, null);
    } catch (error) {
      const raced = await readIndex(userId);
      if (raced) return raced.index;
      throw error;
    }
    return index;
  }
  const index = { activeId: null, ids: [] as string[] };
  try {
    await writeIndex(userId, index, null);
  } catch (error) {
    const raced = await readIndex(userId);
    if (raced) return raced.index;
    throw error;
  }
  return index;
}

async function syncActiveArchive(userId: string, plan: StoredPlan) {
  if (!plan.accepted) return;
  await ensurePlansIndex(userId);
  const current = await readIndex(userId);
  const index = current?.index ?? { activeId: null, ids: [] };
  const id = plan.id ?? index.activeId ?? newPlanId();
  const stored = { ...plan, id };
  if (plan.id !== id) {
    const active = await getAccountStore().getJsonDocument(userId, GOAL_PLAN_KEY);
    if (active) await getAccountStore().putJsonDocument(userId, GOAL_PLAN_KEY, stored, active.version);
  }
  const archived = await readPlanDocument(userId, id);
  await writePlanDocument(userId, id, stored, archived?.version ?? null);
  if (!index.ids.includes(id) || index.activeId !== id) {
    const latest = await readIndex(userId);
    const ids = latest?.index.ids.includes(id) ? latest.index.ids : [...(latest?.index.ids ?? []), id];
    await writeIndex(userId, { activeId: id, ids }, latest?.version ?? null);
  }
}

async function readStored(
  userId: string
): Promise<{ plan: StoredPlan; version: number; updatedAt: number } | null> {
  await ensurePlansIndex(userId);
  const doc = await getAccountStore().getJsonDocument(userId, GOAL_PLAN_KEY);
  if (!doc) return null;
  const plan = storedPlan(doc.data);
  if (!plan) return null;
  const index = (await readIndex(userId))?.index;
  return {
    plan: plan.accepted && index?.activeId ? { ...plan, id: plan.id ?? index.activeId } : plan,
    version: doc.version,
    updatedAt: doc.updatedAt,
  };
}

async function writeStored(userId: string, plan: StoredPlan, version: number | null) {
  await getAccountStore().putJsonDocument(userId, GOAL_PLAN_KEY, plan, version);
  await syncActiveArchive(userId, plan);
  const saved = await getAccountStore().getJsonDocument(userId, GOAL_PLAN_KEY);
  if (!saved) throw new AccountError(404, 'not_found', 'There is no plan to save');
  return { version: saved.version, updatedAt: saved.updatedAt };
}

async function readTargetPlan(
  userId: string,
  target: PlanChatTarget
): Promise<{ plan: StoredPlan; version: number; updatedAt: number; active: boolean } | null> {
  const index = await ensurePlansIndex(userId);
  if (target.mode === 'new') {
    const proposal = await readProposal(userId);
    if (proposal?.proposal.kind === 'new') {
      return { plan: proposal.proposal.plan, version: proposal.version, updatedAt: Date.now(), active: false };
    }
    return null;
  }
  if (target.mode === 'edit' && target.planId !== index.activeId) {
    const proposal = await readProposal(userId);
    if (proposal?.proposal.kind === 'edit' && proposal.proposal.planId === target.planId) {
      return { plan: proposal.proposal.plan, version: proposal.version, updatedAt: Date.now(), active: false };
    }
    const stored = await readPlanDocument(userId, target.planId);
    if (!stored) return null;
    return { ...stored, active: false };
  }
  const current = await readStored(userId);
  if (!current) return null;
  return { ...current, active: true };
}

/** Saves a proposed plan. It is not shown on Home until the athlete accepts it. */
export async function writeProposedPlan(
  userId: string,
  input: unknown,
  target: PlanChatTarget = { mode: 'legacy' }
): Promise<PlanView> {
  const raw = asRecord(input);
  if (typeof raw.goal !== 'string' || !raw.goal.trim()) {
    throw new AccountError(400, 'invalid_request', 'Goal text is required');
  }
  const goal = raw.goal.trim().slice(0, PLAN_LIMITS.goal);
  const trainingPlan =
    typeof raw.trainingPlan === 'string' ? raw.trainingPlan.trim().slice(0, PLAN_LIMITS.goal) : '';
  const weeks = wholeOrNull(raw.weeks, 1, PLAN_LIMITS.weeks);
  const daysPerWeek = wholeOrNull(raw.daysPerWeek, 1, 7);
  const rawSessions = Array.isArray(raw.sessions) ? raw.sessions : [];
  const converted = await convertPlanSessions(
    userId,
    rawSessions.map((item) => {
      const value = asRecord(item);
      const available = value.availableSeconds;
      if (
        available != null &&
        (typeof available !== 'number' ||
          !Number.isInteger(available) ||
          available < 1 ||
          available > AI_WORKOUT_LIMITS.seconds)
      ) {
        throw new AccountError(400, 'invalid_request', 'Available time must be between 1 second and 4 hours.');
      }
      return {
        draft: value.draft ?? item,
        ...(typeof available === 'number' ? { availableSeconds: available } : {}),
      };
    }),
    { allowPendingDistance: true, fitDuration: true }
  );

  const now = Date.now();
  const [context, baselineState] = await Promise.all([
    loadWorkoutBuildContext(userId),
    refreshBaselines(userId, now),
  ]);
  const sport: BaselineSport = isBaselineSport(context.sport) ? context.sport : 'StandUpPaddling';
  const savedBaseline = baselineState.baselines[sport] ?? null;
  const reuse = recentBaseline(savedBaseline, now);
  const baseline = reuse ? savedBaseline : null;
  const athlete = await athleteTesting(userId, context);
  const protocol = protocolFor(athlete, savedBaseline);

  let sessions = converted.sessions.map((session) => personalizedSession(session, sport, baseline));
  sessions = sessions.map((session) => {
    if (session.availableSeconds == null || workoutTotals(session.workout).seconds === session.availableSeconds)
      return session;
    const fitted = fitWorkoutToTime(
      session.draft,
      session.workout,
      session.availableSeconds,
      baseline ? thresholdPaceOf(baseline) : null
    );
    return fitted ? personalizedSession({ ...session, draft: fitted.draft, workout: fitted.workout }, sport, baseline) : session;
  });
  const mismatches: string[] = [];
  const reported = new Set<string>();
  sessions.forEach((session, index) => {
    if (session.availableSeconds == null) return;
    const total = workoutTotals(session.workout).seconds;
    if (total !== session.availableSeconds) {
      // Repeated weeks contain the same workout; report each distinct workout once.
      const key = JSON.stringify([session.draft, session.availableSeconds]);
      if (reported.has(key)) return;
      reported.add(key);
      const actual = total == null ? 'an unknown number of' : Math.round((total / 60) * 100) / 100;
      const target = Math.round((session.availableSeconds / 60) * 100) / 100;
      const difference =
        total == null
          ? ''
          : total < session.availableSeconds
            ? ` It needs ${Math.round(((session.availableSeconds - total) / 60) * 100) / 100} more minutes.`
            : ` It is ${Math.round(((total - session.availableSeconds) / 60) * 100) / 100} minutes too long.`;
      const location =
        daysPerWeek != null
          ? `Week ${Math.floor(index / daysPerWeek) + 1}, workout ${(index % daysPerWeek) + 1}`
          : `Session ${index + 1}`;
      mismatches.push(`${location} (${session.workout.name}) lasts ${actual} minutes; the athlete has ${target} minutes.${difference}`);
    }
  });
  if (mismatches.length) {
    throw new AccountError(
      400,
      'invalid_request',
      mismatches.slice(0, 8).join(' ') +
        ' Redesign the main set of each of these workouts for its purpose so that warm-up, main work, recovery and cool-down together equal the available time. Use minutes for every step and every recovery; for example, 45 seconds is 0.75 minutes.'
    );
  }
  if (!reuse) {
    sessions[0] = testSession(sessions[0], protocol, sport, savedBaseline != null);
    if (sessions.length > 1) {
      sessions[1] = easySession(
        sessions[1],
        sport,
        baseline,
        'Easy paddling helps you recover after your baseline test while you practise a relaxed grip and a smooth finish.'
      );
    }
  }

  const perWeek = daysPerWeek ?? 3;
  const daysSince = reuse && baseline ? (now - baseline.testedAt) / 86_400_000 : 0;
  // The final session of each four-week block is the retest.
  let retestIndex = reuse
    ? Math.max(1, Math.round(((28 - daysSince) / 7) * perWeek) - 1)
    : 4 * perWeek - 1;
  // Beginners can take the 4-minute test after three workouts, which a four-week block usually provides.
  const retestProtocol: BaselineProtocol =
    protocol === 'beginner' && perWeek * 4 - 1 + context.load.history.length < 3
      ? 'beginner'
      : 'standard';
  for (; retestIndex < sessions.length; retestIndex += 4 * perWeek) {
    if (retestIndex === 0) continue;
    sessions[retestIndex] = testSession(sessions[retestIndex], retestProtocol, sport, true);
    const before = retestIndex - 1;
    if (before >= 0 && !sessions[before].workout.coaching?.test) {
      sessions[before] = easySession(
        sessions[before],
        sport,
        baseline,
        'Easy paddling keeps you fresh for your retest and gives you time to practise a clean catch and steady rhythm.'
      );
    }
  }

  const shortTest = sessions.find(
    (session) =>
      session.workout.coaching?.test &&
      session.availableSeconds != null &&
      session.availableSeconds < BASELINE_MIN_SECONDS
  );
  if (shortTest) {
    throw new AccountError(
      400,
      'invalid_request',
      `Session ${sessions.indexOf(shortTest) + 1} is a baseline test, which needs at least 16 minutes including warm-up and cool-down. Ask the athlete whether they can give that test 16 minutes.`
    );
  }

  const first = sessions[0];
  const threshold = baseline ? thresholdPaceOf(baseline) : null;
  const load = checkLoadLimits(first.workout, {
    ...context.load,
    athleteChosenDuration: first.availableSeconds != null,
    thresholdPaceSecondsPer500m: threshold,
    intensity: first.workout.coaching?.test ? undefined : intensityForDraft(first.draft, threshold),
  });
  if (!load.ok) {
    const total = workoutTotals(first.workout).seconds;
    const duration =
      total == null
        ? ''
        : ` The first workout lasts ${Math.round((total / 60) * 100) / 100} minutes.`;
    throw new AccountError(
      400,
      'invalid_request',
      load.violations.map((item) => item.message).join(' ') + duration
    );
  }

  const plan: StoredPlan = {
    accepted: false,
    goal,
    ...(trainingPlan ? { trainingPlan } : {}),
    weeks,
    daysPerWeek,
    sessions,
    nextIndex: 0,
    thresholdPaceSecondsPer500m: threshold,
    sport,
    baselineRevision: revisionOf(baseline),
    ...(savedBaseline && !baseline ? { staleBaseline: (savedBaseline as Baseline).workoutId } : {}),
  };
  const index = await ensurePlansIndex(userId);
  if (target.mode === 'new' || (target.mode === 'edit' && target.planId !== index.activeId)) {
    if (target.mode === 'new' && index.ids.length >= PLAN_LIMITS.savedPlans) {
      throw new AccountError(400, 'invalid_request', 'You already have 8 saved plans. Delete one before creating another.');
    }
    if (target.mode === 'edit') {
      const existing = await readPlanDocument(userId, target.planId);
      if (!existing?.plan.accepted) throw new AccountError(404, 'not_found', 'There is no plan to edit');
    }
    const currentProposal = await readProposal(userId);
    const saved = await writeProposal(
      userId,
      {
        kind: target.mode === 'new' ? 'new' : 'edit',
        ...(target.mode === 'edit' ? { planId: target.planId } : {}),
        plan,
      },
      currentProposal?.version ?? null
    );
    return viewOf(plan, saved.version, saved.updatedAt, false, null, baseline);
  }
  const current = await readStored(userId);
  const stored = current?.plan.accepted ? { ...current.plan, pending: plan } : plan;
  const saved = await writeStored(userId, stored, current?.version ?? null);
  return viewOf(plan, saved.version, saved.updatedAt, false, null, baseline);
}

async function finishAcceptedPlan(userId: string, selected: StoredPlan): Promise<StoredPlan> {
  let plan = {
    ...selected,
    accepted: true,
    nextIndex: selected.accepted ? selected.nextIndex : 0,
  };
  if (!plan.sport) return plan;
  const state = await refreshBaselines(userId);
  const baseline = planBaseline(plan, state.baselines[plan.sport]);
  if (!selected.accepted) {
    if (baseline && recentBaseline(baseline) && plan.sessions[0]?.workout.coaching?.test) {
      const sessions = [...plan.sessions];
      sessions[0] = restoreTraining(sessions[0], plan.sport, baseline);
      if (sessions[1]?.beforeEasy) sessions[1] = restoreTraining(sessions[1], plan.sport, baseline);
      plan = { ...plan, sessions };
    }
    plan = refreshBaselinePlan(plan, baseline, baseline?.protocol ?? 'standard', Date.now());
  }
  return plan;
}

export async function acceptPlan(userId: string): Promise<PlanView> {
  const proposal = await readProposal(userId);
  if (proposal?.proposal.kind === 'new') {
    const index = await ensurePlansIndex(userId);
    if (index.ids.length >= PLAN_LIMITS.savedPlans) {
      throw new AccountError(400, 'invalid_request', 'You already have 8 saved plans. Delete one before creating another.');
    }
    const current = await readStored(userId);
    if (current?.plan.accepted) await syncActiveArchive(userId, current.plan);
    const id = newPlanId();
    const plan = { ...(await finishAcceptedPlan(userId, proposal.proposal.plan)), id };
    const saved = await writeStored(userId, plan, current?.version ?? null);
    const latest = await readIndex(userId);
    const ids = latest?.index.ids.includes(id) ? latest.index.ids : [...(latest?.index.ids ?? []), id];
    await writeIndex(userId, { activeId: id, ids }, latest?.version ?? null);
    await clearProposal(userId);
    const goal = await readGoalText(userId);
    await writeGoalText(userId, plan.goal, goal.version);
    const baseline = plan.sport
      ? planBaseline(plan, (await readBaselineState(userId)).state.baselines[plan.sport])
      : undefined;
    return viewOf(plan, saved.version, saved.updatedAt, false, null, baseline);
  }
  if (proposal?.proposal.kind === 'edit' && proposal.proposal.planId) {
    const index = await ensurePlansIndex(userId);
    if (proposal.proposal.planId !== index.activeId) {
      const existing = await readPlanDocument(userId, proposal.proposal.planId);
      if (!existing) throw new AccountError(404, 'not_found', 'There is no plan to accept');
      const plan = {
        ...(await finishAcceptedPlan(userId, proposal.proposal.plan)),
        id: proposal.proposal.planId,
        nextIndex: existing.plan.nextIndex,
      };
      const saved = await writePlanDocument(userId, proposal.proposal.planId, plan, existing.version);
      await clearProposal(userId);
      const baseline = plan.sport
        ? planBaseline(plan, (await readBaselineState(userId)).state.baselines[plan.sport])
        : undefined;
      return viewOf(plan, saved.version, saved.updatedAt, false, null, baseline);
    }
  }
  if (proposal) await clearProposal(userId);
  const current = await readStored(userId);
  if (!current) throw new AccountError(404, 'not_found', 'There is no plan to accept');
  const selected = current.plan.pending ?? current.plan;
  let plan = {
    ...selected,
    ...(current.plan.id ? { id: current.plan.id } : {}),
    accepted: true,
    nextIndex: selected.accepted ? selected.nextIndex : 0,
  };
  let baseline: Baseline | null | undefined;
  if (plan.sport) {
    const state = await refreshBaselines(userId);
    baseline = planBaseline(plan, state.baselines[plan.sport]);
    if (!selected.accepted) {
      // A baseline confirmed while this plan was waiting can replace its initial test.
      if (baseline && recentBaseline(baseline) && plan.sessions[0]?.workout.coaching?.test) {
        const sessions = [...plan.sessions];
        sessions[0] = restoreTraining(sessions[0], plan.sport, baseline);
        if (sessions[1]?.beforeEasy)
          sessions[1] = restoreTraining(sessions[1], plan.sport, baseline);
        plan = { ...plan, sessions };
      }
      plan = refreshBaselinePlan(plan, baseline, baseline?.protocol ?? 'standard', Date.now());
    }
  }
  const saved = await writeStored(userId, plan, current.version);
  const goal = await readGoalText(userId);
  await writeGoalText(userId, plan.goal, goal.version);
  const stored = await readStored(userId);
  return viewOf(stored?.plan ?? plan, saved.version, saved.updatedAt, false, null, baseline);
}

export async function readAcceptedPlan(userId: string): Promise<PlanView | null> {
  const current = await readStored(userId);
  if (!current?.plan.accepted) return null;

  if (current.plan.sport) {
    const now = Date.now();
    const state = await refreshBaselines(userId, now);
    const baseline = planBaseline(current.plan, state.baselines[current.plan.sport]);
    let protocol: BaselineProtocol = baseline?.protocol ?? 'standard';
    if (baseline && now >= nextRetestAt(baseline) && baseline.protocol === 'beginner') {
      const context = await loadWorkoutBuildContext(userId);
      protocol = context.load.history.length >= 3 ? 'standard' : 'beginner';
    }
    const awaitingReview = state.pending.some((p) => p.sport === current.plan.sport);
    const previousSession = current.plan.sessions[current.plan.nextIndex - 1];
    // Give the athlete time to review or recover from the test they just finished.
    const justTested = previousSession?.workout.coaching?.test != null;
    const updated = refreshBaselinePlan(
      current.plan,
      baseline,
      protocol,
      awaitingReview || justTested
        ? Math.min(now, baseline ? nextRetestAt(baseline) - 1 : now)
        : now
    );
    if (JSON.stringify(updated) === JSON.stringify(current.plan)) {
      return viewOf(current.plan, current.version, current.updatedAt, false, null, baseline);
    }
    const previous = current.plan.thresholdPaceSecondsPer500m;
    const saved = await writeStored(userId, updated, current.version);
    return viewOf(
      updated,
      saved.version,
      saved.updatedAt,
      previous !== updated.thresholdPaceSecondsPer500m,
      previous,
      baseline
    );
  }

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

export async function readPlanForCoach(
  userId: string,
  target: PlanChatTarget = { mode: 'legacy' }
): Promise<PlanView | null> {
  if (target.mode === 'new') {
    const proposal = await readProposal(userId);
    if (proposal?.proposal.kind !== 'new') return null;
    const plan = proposal.proposal.plan;
    return viewOf(plan, proposal.version, Date.now(), false, null);
  }
  const current =
    target.mode === 'edit'
      ? await readTargetPlan(userId, target)
      : await readStored(userId);
  if (!current) return null;
  const plan = current.plan.pending ?? current.plan;
  const view = viewOf(plan, current.version, current.updatedAt, false, null);
  if (!plan.sport) return view;
  // The coach writes training sessions; the app inserts tests and recovery sessions itself.
  return {
    ...view,
    sessions: view.sessions.map((session, index) => {
      const stored = plan.sessions[index];
      const original = stored.original ?? stored.beforeEasy;
      if (!original || (plan.accepted && index < plan.nextIndex)) return session;
      const converted = convertAiDraft(original, {
        id: stored.id,
        thresholdPaceSecondsPer500m: plan.thresholdPaceSecondsPer500m,
        allowPendingDistance: true,
      });
      return converted.ok ? { ...session, draft: original, workout: converted.workout } : session;
    }),
  };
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
  const baseline = plan.sport
    ? planBaseline(plan, (await readBaselineState(userId)).state.baselines[plan.sport])
    : undefined;
  return viewOf(plan, saved.version, saved.updatedAt, false, null, baseline);
}

export type PlanBaselineAction = 'skip' | 'gentle' | 'standard' | 'retest';

/** Changes the next test, or schedules a retest, in the accepted or proposed plan. */
export async function changePlanBaseline(
  userId: string,
  action: PlanBaselineAction,
  proposed = false
): Promise<PlanView> {
  const proposal = proposed ? await readProposal(userId) : null;
  if (proposed && proposal) {
    const selected = proposal.proposal.plan;
    if (!selected.sport)
      throw new AccountError(404, 'not_found', 'There is no plan with baseline testing');
    const sport = selected.sport;
    const [context, { state }] = await Promise.all([
      loadWorkoutBuildContext(userId),
      readBaselineState(userId),
    ]);
    const baseline = planBaseline(selected, state.baselines[sport]);
    const athlete = await athleteTesting(userId, context);
    const sessions = [...selected.sessions];
    const index = 0;
    if (index >= sessions.length) {
      throw new AccountError(400, 'invalid_request', 'You finished every workout in this plan');
    }
    let skippedBaseline = selected.skippedBaseline === true;
    let deferredRetestUntil = selected.deferredRetestUntil;
    const session = sessions[index];
    if (action === 'skip') {
      if (!session.workout.coaching?.test) {
        throw new AccountError(400, 'invalid_request', 'The next workout is not a baseline test');
      }
      sessions[index] = restoreTraining(session, sport, baseline);
      if (!baseline) skippedBaseline = true;
      else if (Date.now() >= nextRetestAt(baseline)) {
        deferredRetestUntil = Date.now() + 28 * 86_400_000;
      }
      if (index === 0 && sessions[1]?.beforeEasy) {
        sessions[1] = restoreTraining(sessions[1], sport, baseline);
      }
    } else if (action === 'gentle' || action === 'standard') {
      if (!session.workout.coaching?.test) {
        throw new AccountError(400, 'invalid_request', 'The next workout is not a baseline test');
      }
      if (action === 'standard' && athlete.beginner && !athlete.experiencedEnough) {
        throw new AccountError(
          400,
          'invalid_request',
          'Start with the gentle test. The 4-minute test is available after three workouts.'
        );
      }
      sessions[index] = testSession(
        session,
        action === 'gentle' ? 'beginner' : 'standard',
        sport,
        session.workout.coaching.retest === true
      );
    } else {
      if (session.availableSeconds != null && session.availableSeconds < BASELINE_MIN_SECONDS) {
        throw new AccountError(
          400,
          'invalid_request',
          'A baseline test needs at least 16 minutes. Ask the coach for more time for this workout.'
        );
      }
      const protocol = protocolFor(athlete, baseline);
      sessions[index] = testSession(session, protocol, sport, baseline != null);
      skippedBaseline = false;
    }
    const updated: StoredPlan = {
      ...selected,
      sessions,
      skippedBaseline,
      ...(deferredRetestUntil != null ? { deferredRetestUntil } : {}),
    };
    if (!skippedBaseline) delete updated.skippedBaseline;
    const saved = await writeProposal(userId, { ...proposal.proposal, plan: updated }, proposal.version);
    return viewOf(updated, saved.version, saved.updatedAt, false, null, baseline);
  }
  const current = await readStored(userId);
  if (!current) throw new AccountError(404, 'not_found', 'There is no plan to change');
  const selected = proposed
    ? (current.plan.pending ?? (current.plan.accepted ? null : current.plan))
    : current.plan;
  if (!selected?.sport)
    throw new AccountError(404, 'not_found', 'There is no plan with baseline testing');
  if (!proposed && !selected.accepted)
    throw new AccountError(404, 'not_found', 'There is no accepted plan');

  const sport = selected.sport;
  const [context, { state }] = await Promise.all([
    loadWorkoutBuildContext(userId),
    readBaselineState(userId),
  ]);
  const baseline = planBaseline(selected, state.baselines[sport]);
  const athlete = await athleteTesting(userId, context);
  const sessions = [...selected.sessions];
  const index = selected.accepted ? selected.nextIndex : 0;
  if (index >= sessions.length) {
    throw new AccountError(400, 'invalid_request', 'You finished every workout in this plan');
  }
  let skippedBaseline = selected.skippedBaseline === true;
  let deferredRetestUntil = selected.deferredRetestUntil;
  const session = sessions[index];

  if (action === 'skip') {
    if (!session.workout.coaching?.test) {
      throw new AccountError(400, 'invalid_request', 'The next workout is not a baseline test');
    }
    sessions[index] = restoreTraining(session, sport, baseline);
    if (!baseline) skippedBaseline = true;
    else if (Date.now() >= nextRetestAt(baseline)) {
      deferredRetestUntil = Date.now() + 28 * 86_400_000;
    }
    if (index === 0 && sessions[1]?.beforeEasy) {
      sessions[1] = restoreTraining(sessions[1], sport, baseline);
    }
  } else if (action === 'gentle' || action === 'standard') {
    if (!session.workout.coaching?.test) {
      throw new AccountError(400, 'invalid_request', 'The next workout is not a baseline test');
    }
    if (action === 'standard' && athlete.beginner && !athlete.experiencedEnough) {
      throw new AccountError(
        400,
        'invalid_request',
        'Start with the gentle test. The 4-minute test is available after three workouts.'
      );
    }
    sessions[index] = testSession(
      session,
      action === 'gentle' ? 'beginner' : 'standard',
      sport,
      session.workout.coaching.retest === true
    );
  } else {
    if (session.availableSeconds != null && session.availableSeconds < BASELINE_MIN_SECONDS) {
      throw new AccountError(
        400,
        'invalid_request',
        'A baseline test needs at least 16 minutes. Ask the coach for more time for this workout.'
      );
    }
    const protocol = protocolFor(athlete, baseline);
    sessions[index] = testSession(session, protocol, sport, baseline != null);
    skippedBaseline = false;
  }

  const updated: StoredPlan = {
    ...selected,
    sessions,
    skippedBaseline,
    ...(deferredRetestUntil != null ? { deferredRetestUntil } : {}),
  };
  if (!skippedBaseline) delete updated.skippedBaseline;

  const stored = proposed && current.plan.pending ? { ...current.plan, pending: updated } : updated;
  const saved = await writeStored(userId, stored, current.version);
  return viewOf(updated, saved.version, saved.updatedAt, false, null, baseline);
}

async function loadSavedPlan(userId: string, id: string) {
  const index = await ensurePlansIndex(userId);
  if (!index.ids.includes(id)) throw new AccountError(404, 'not_found', 'There is no saved plan');
  if (index.activeId === id) {
    const current = await readStored(userId);
    if (!current?.plan.accepted) throw new AccountError(404, 'not_found', 'There is no saved plan');
    return { plan: current.plan, version: current.version, updatedAt: current.updatedAt, active: true };
  }
  const stored = await readPlanDocument(userId, id);
  if (!stored?.plan.accepted) throw new AccountError(404, 'not_found', 'There is no saved plan');
  return { ...stored, active: false };
}

export async function listSavedPlans(userId: string): Promise<{
  activeId: string | null;
  plans: SavedPlanSummary[];
}> {
  const index = await ensurePlansIndex(userId);
  const current = await readStored(userId);
  if (current?.plan.accepted) await syncActiveArchive(userId, current.plan);
  const latest = (await readIndex(userId))?.index ?? index;
  const plans: SavedPlanSummary[] = [];
  for (const id of latest.ids) {
    const loaded =
      latest.activeId === id && current?.plan.accepted
        ? { plan: current.plan, updatedAt: current.updatedAt }
        : await readPlanDocument(userId, id);
    if (!loaded?.plan.accepted) continue;
    plans.push(summaryOf(id, loaded.plan, loaded.updatedAt, latest.activeId === id));
  }
  return { activeId: latest.activeId, plans };
}

export async function readSavedPlan(userId: string, id: string): Promise<PlanView> {
  const loaded = await loadSavedPlan(userId, id);
  const baseline = loaded.plan.sport
    ? planBaseline(loaded.plan, (await readBaselineState(userId)).state.baselines[loaded.plan.sport])
    : undefined;
  return viewOf(loaded.plan, loaded.version, loaded.updatedAt, false, null, baseline);
}

export async function activatePlan(userId: string, id: string): Promise<PlanView> {
  const index = await ensurePlansIndex(userId);
  if (!index.ids.includes(id)) throw new AccountError(404, 'not_found', 'There is no saved plan');
  const current = await readStored(userId);
  if (index.activeId === id && current?.plan.accepted) {
    return (await readAcceptedPlan(userId))!;
  }
  if (current?.plan.accepted) await syncActiveArchive(userId, current.plan);
  const next = await readPlanDocument(userId, id);
  if (!next?.plan.accepted) throw new AccountError(404, 'not_found', 'There is no saved plan');
  const latest = await readStored(userId);
  await writeStored(userId, { ...next.plan, id }, latest?.version ?? null);
  const savedIndex = await readIndex(userId);
  await writeIndex(userId, { activeId: id, ids: savedIndex?.index.ids ?? index.ids }, savedIndex?.version ?? null);
  const goal = await readGoalText(userId);
  await writeGoalText(userId, next.plan.goal, goal.version);
  const accepted = await readAcceptedPlan(userId);
  if (!accepted) throw new AccountError(404, 'not_found', 'There is no saved plan');
  return accepted;
}

export async function deleteSavedPlan(
  userId: string,
  id: string
): Promise<{ activeId: string | null; plans: SavedPlanSummary[] }> {
  const index = await ensurePlansIndex(userId);
  if (!index.ids.includes(id)) throw new AccountError(404, 'not_found', 'There is no saved plan');
  const proposal = await readProposal(userId);
  if (proposal?.proposal.planId === id) await clearProposal(userId);
  await getAccountStore().deleteDocument(userId, goalPlanDocumentKey(id));
  const ids = index.ids.filter((item) => item !== id);
  const activeId = index.activeId === id ? null : index.activeId;
  const currentIndex = await readIndex(userId);
  await writeIndex(userId, { activeId, ids }, currentIndex?.version ?? null);
  if (index.activeId === id) {
    const current = await getAccountStore().getJsonDocument(userId, GOAL_PLAN_KEY);
    if (current) await getAccountStore().deleteDocument(userId, GOAL_PLAN_KEY);
    const goal = await readGoalText(userId);
    if (goal.text) await writeGoalText(userId, '', goal.version);
  }
  return listSavedPlans(userId);
}

/** Keeps the active plan goal in step with a hand-edited saved goal. */
export async function syncActivePlanGoal(userId: string, text: string | null) {
  if (!text) return;
  const current = await readStored(userId);
  if (!current?.plan.accepted || current.plan.goal === text) return;
  await writeStored(userId, { ...current.plan, goal: text }, current.version);
}
