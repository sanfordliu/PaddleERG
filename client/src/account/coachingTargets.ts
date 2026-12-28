import { useMemo } from 'react';
import {
  baselineTargets,
  coachedEffort,
  type Baseline,
  type StructuredWorkout,
  type TrainingEffort,
} from '@paddleerg/shared';
import { accountApi } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { useCoachingCache } from '@/src/account/coachingCache';
import { usePlanFollow } from '@/src/account/planFollow';
import type { TargetConfig, TargetMetricId } from '@/src/metrics/bands';
import { emptyTargetConfig } from '@/src/metrics/bands';
import { deriveCoachingTargets, type CoachingTargets } from '@/src/metrics/coachingTargets';
import { resolveTarget } from '@/src/metrics/trainingBands';
import { useAthleteStore } from '@/src/store/athleteStore';
import { currentUserId, useAuthStore } from '@/src/store/authStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { runSteps } from '@/src/workouts/core/engine';
import type { StravaSportType } from '@/src/strava/config';

const refreshing = new Map<string, Promise<void>>();

export function refreshCoachingTargets(userId = currentUserId(), fresh = false): Promise<void> {
  if (!userId || !useAccountStore.getState().live) return Promise.resolve();
  const existing = refreshing.get(userId);
  if (existing) {
    // A request already in flight may have started before the workout was uploaded.
    return fresh ? existing.then(() => refreshCoachingTargets(userId)) : existing;
  }
  const work = (async () => {
    const baseline = await Promise.allSettled([accountApi.getBaseline(userId)]);
    const results = [
      ...baseline,
      ...(await Promise.allSettled([accountApi.getGoals(userId), accountApi.getPlan(userId)])),
    ];
    if (currentUserId() !== userId) return;
    const failed = results.some((r) => r.status === 'rejected');
    useCoachingCache.setState((s) =>
      s.userId === userId || s.userId === null
        ? { userId, error: failed }
        : { userId, goal: null, plan: null, baseline: null, error: failed }
    );
  })().finally(() => {
    refreshing.delete(userId);
  });
  refreshing.set(userId, work);
  return work;
}

type ActiveWorkout = {
  workout: StructuredWorkout;
  blockIndex: number;
  stepIndex: number;
} | null;

function activeWorkout(): ActiveWorkout {
  const { intervalRun, leadIn, phase } = useWorkoutStore.getState();
  if (leadIn) return { workout: leadIn.workout, blockIndex: 0, stepIndex: 0 };
  if (phase !== 'idle' && intervalRun && !intervalRun.done) {
    const step = runSteps(intervalRun)[intervalRun.index];
    if (step) {
      return {
        workout: intervalRun.workout,
        blockIndex: step.blockIndex,
        stepIndex: step.stepIndex,
      };
    }
  }
  return null;
}

const EFFORTS: TrainingEffort[] = ['easy', 'steady', 'threshold', 'hard'];

function personalized(
  derived: CoachingTargets | null,
  baseline: Baseline | null,
  plan: ReturnType<typeof useCoachingCache.getState>['plan'],
  followed: string | null,
  active: ActiveWorkout
): CoachingTargets | null {
  const session = plan?.accepted
    ? (plan.sessions[
        followed
          ? Math.max(
              0,
              plan.sessions.findIndex((s) => s.id === followed)
            )
          : plan.nextIndex
      ] ?? plan.sessions[plan.nextIndex])
    : null;

  // A live workout carries the targets it started with.
  const live = active?.workout.coaching ? active : null;
  if (live) {
    const coaching = live.workout.coaching!;
    const effort = coachedEffort(live.workout, live.blockIndex, live.stepIndex);
    const targets = effort && effort !== 'rest' ? (coaching.targets?.[effort] ?? null) : null;
    return buildPersonalized(
      derived,
      targets,
      effort && effort !== 'rest' ? effort : null,
      coaching.test != null
    );
  }

  if (!baseline) {
    if (plan?.accepted && plan.sport && derived?.source === 'plan') {
      return buildPersonalized(derived, null, null, Boolean(session?.workout.coaching?.test));
    }
    return derived;
  }

  let effort: TrainingEffort = 'steady';
  if (derived?.session && session) {
    if (session.workout.coaching?.test) {
      return buildPersonalized(derived, null, null, true);
    }
    effort = derived.session.effort;
  } else if (derived?.source === 'goal') {
    // Use the steady zone as the general target when there is no planned session.
    effort = 'steady';
  }
  if (baseline.protocol === 'beginner' && EFFORTS.indexOf(effort) > 1) effort = 'steady';
  return buildPersonalized(derived, baselineTargets(baseline, effort), effort, false);
}

function buildPersonalized(
  derived: CoachingTargets | null,
  targets: ReturnType<typeof baselineTargets>,
  effort: TrainingEffort | null,
  test: boolean
): CoachingTargets {
  const off = { lo: null, hi: null, nearMargin: null };
  const pace = targets ? { ...targets.pace, nearMargin: 5 } : off;
  const power = targets?.power
    ? {
        ...targets.power,
        nearMargin: Math.max(1, Math.round(((targets.power.lo + targets.power.hi) / 2) * 0.13)),
      }
    : off;
  const spm = targets?.spm ? { ...targets.spm, nearMargin: 4 } : off;
  return {
    source: derived?.source ?? 'goal',
    goal: derived?.goal ?? '',
    session: derived?.session ?? null,
    planGoalChanged: derived?.planGoalChanged ?? false,
    personalized: true,
    baselineTest: test,
    effort,
    targets: {
      spm,
      pace,
      avgPace: pace,
      power,
      avgPower: power,
    },
  };
}

function derive(
  userId: string | null,
  live: boolean,
  cache: ReturnType<typeof useCoachingCache.getState>,
  sport: StravaSportType,
  profile: ReturnType<typeof useAthleteStore.getState>['profile'],
  threshold: number | undefined,
  followed: string | null,
  active: ActiveWorkout = null
): CoachingTargets | null {
  if (!userId || !live || cache.userId !== userId) return null;
  let plan = cache.plan;
  // Keep the session being paddled as the source until that workout is finished.
  if (plan?.accepted && followed) {
    const index = plan.sessions.findIndex((s) => s.id === followed);
    if (index >= 0 && index !== plan.nextIndex) plan = { ...plan, nextIndex: index };
  }

  const liveCoaching = active?.workout.coaching;
  const inWorkout =
    useWorkoutStore.getState().phase !== 'idle' || useWorkoutStore.getState().leadIn != null;
  const planSport = plan?.accepted ? plan.sport : undefined;
  const targetSport = liveCoaching?.sport ?? planSport ?? sport;
  const cachedBaseline = cache.baseline?.baselines?.[targetSport] ?? null;
  const baseline =
    !liveCoaching && planSport && plan && 'baseline' in plan
      ? (plan.baseline ?? null)
      : cachedBaseline;

  const derived = deriveCoachingTargets({
    goal: cache.goal,
    plan,
    sport,
    profile,
    threshold: baseline ? Math.round(500 / baseline.thresholdSpeed) : threshold,
  });

  // Free paddle and standalone workouts keep their existing behavior.
  if (inWorkout && !liveCoaching && !followed) {
    return derived;
  }
  if (liveCoaching || planSport || baseline) {
    return personalized(derived, baseline, plan, followed, active);
  }
  return derived;
}

export function effectiveTarget(
  stored: TargetConfig | undefined,
  id: TargetMetricId,
  threshold: number | undefined,
  derived: CoachingTargets | null
): TargetConfig {
  const base = stored ?? emptyTargetConfig();
  if (!derived) return resolveTarget(base, id, threshold);
  if (derived.personalized && stored?.userModified && !derived.baselineTest) {
    return stored;
  }
  const range = derived.targets[id];
  if (derived.personalized && (range.lo == null || range.hi == null)) {
    return { ...base, enabled: false, lo: null, hi: null, userModified: false };
  }
  return {
    ...range,
    enabled: stored ? stored.enabled : true,
    userModified: false,
  };
}

export function currentCoachingTargets(sport?: StravaSportType): CoachingTargets | null {
  const selected = sport ?? useStravaStore.getState().sportType;
  return derive(
    currentUserId(),
    useAccountStore.getState().live,
    useCoachingCache.getState(),
    selected,
    useAthleteStore.getState().profile,
    useTrainingStore.getState().bands[selected]?.value,
    usePlanFollow.getState().sessionId,
    activeWorkout()
  );
}

export function useCoachingTargets(): CoachingTargets | null {
  useAuthStore((s) => s.sessionUser);
  useAuthStore((s) => s.tokens);
  const userId = currentUserId();
  const live = useAccountStore((s) => s.live);
  const cache = useCoachingCache();
  const sport = useStravaStore((s) => s.sportType);
  const profile = useAthleteStore((s) => s.profile);
  const threshold = useTrainingStore((s) => s.bands[sport]?.value);
  const followed = usePlanFollow((s) => s.sessionId);
  const intervalRun = useWorkoutStore((s) => s.intervalRun);
  const leadIn = useWorkoutStore((s) => s.leadIn);
  const phase = useWorkoutStore((s) => s.phase);
  const stepKey = leadIn
    ? `lead:${leadIn.workout.id}`
    : intervalRun
      ? `${intervalRun.workout.id}:${intervalRun.index}:${intervalRun.done}`
      : '';
  const runWorkout = leadIn?.workout ?? intervalRun?.workout ?? null;
  return useMemo(
    () => derive(userId, live, cache, sport, profile, threshold, followed, activeWorkout()),
    // The step key changes only when the live workout moves to another step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [userId, live, cache, sport, profile, threshold, followed, stepKey, runWorkout, phase]
  );
}
