import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { useAccountStore } from '@/src/account/accountStore';
import { accountApi } from '@/src/account/api';
import { useCoachingCache } from '@/src/account/coachingCache';
import { currentActivePlan, type PlanState } from '@/src/account/plan';
import { selectAuthUserId, useAuthStore } from '@/src/store/authStore';

/**
 * The signed-in athlete's running plan, and whether Home can tell if one exists.
 * Signed out, or accounts off, counts as known with no plan.
 */
export function useActivePlan() {
  const userId = useAuthStore(selectAuthUserId);
  const tokensLoaded = useAuthStore((s) => s.tokensLoaded);
  const live = useAccountStore((s) => s.live);
  const checked = useAccountStore((s) => s.checked);
  const focused = useIsFocused();
  const [plan, setPlan] = useState<PlanState | null>(null);
  const [fetchedFor, setFetchedFor] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!focused || !live || !userId) return;
    void accountApi
      .getPlan(userId)
      .then((reply) => {
        if (!active) return;
        setPlan(reply.plan);
        setFetchedFor(userId);
      })
      .catch(() => {
        if (!active) return;
        setPlan(null);
        setFetchedFor(userId);
      });
    return () => {
      active = false;
    };
  }, [focused, live, userId]);

  const cachedPlan = useCoachingCache((s) => (s.userId === userId ? s.plan : null));
  const visiblePlan = live && userId ? currentActivePlan(plan, cachedPlan) : null;

  let known = false;
  if (tokensLoaded) {
    if (!userId) known = true;
    else if (checked && !live) known = true;
    else if (live && (visiblePlan || fetchedFor === userId)) known = true;
  }

  return {
    known,
    hasPlan: Boolean(visiblePlan),
    plan: visiblePlan,
    userId,
    live,
    checked,
    tokensLoaded,
  };
}
