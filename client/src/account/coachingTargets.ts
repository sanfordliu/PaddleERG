import { useMemo } from 'react';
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
import type { StravaSportType } from '@/src/strava/config';

const refreshing = new Map<string, Promise<void>>();

export function refreshCoachingTargets(userId = currentUserId()): Promise<void> {
  if (!userId || !useAccountStore.getState().live) return Promise.resolve();
  const existing = refreshing.get(userId);
  if (existing) return existing;
  const work = (async () => {
    const results = await Promise.allSettled([accountApi.getGoals(userId), accountApi.getPlan(userId)]);
    if (currentUserId() !== userId) return;
    const failed = results.some((r) => r.status === 'rejected');
    useCoachingCache.setState((s) =>
      s.userId === userId || s.userId === null
        ? { userId, error: failed }
        : { userId, goal: null, plan: null, error: failed }
    );
  })().finally(() => {
    refreshing.delete(userId);
  });
  refreshing.set(userId, work);
  return work;
}

function derive(
  userId: string | null,
  live: boolean,
  cache: ReturnType<typeof useCoachingCache.getState>,
  sport: StravaSportType,
  profile: ReturnType<typeof useAthleteStore.getState>['profile'],
  threshold: number | undefined,
  followed: string | null
): CoachingTargets | null {
  if (!userId || !live || cache.userId !== userId) return null;
  let plan = cache.plan;
  // Keep the session being paddled as the source until that workout is finished.
  if (plan?.accepted && followed) {
    const index = plan.sessions.findIndex((s) => s.id === followed);
    if (index >= 0 && index !== plan.nextIndex) plan = { ...plan, nextIndex: index };
  }
  return deriveCoachingTargets({ goal: cache.goal, plan, sport, profile, threshold });
}

export function effectiveTarget(
  stored: TargetConfig | undefined,
  id: TargetMetricId,
  threshold: number | undefined,
  derived: CoachingTargets | null
): TargetConfig {
  const base = stored ?? emptyTargetConfig();
  if (!derived) return resolveTarget(base, id, threshold);
  return {
    ...derived.targets[id],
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
    usePlanFollow.getState().sessionId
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
  return useMemo(
    () => derive(userId, live, cache, sport, profile, threshold, followed),
    [userId, live, cache, sport, profile, threshold, followed]
  );
}
