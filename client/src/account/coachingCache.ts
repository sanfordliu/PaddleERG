import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { BaselineView } from '@paddleerg/shared';
import type { PlanState } from '@/src/account/plan';
import { currentUserId } from '@/src/store/authStore';

interface CoachingCache {
  userId: string | null;
  goal: string | null;
  plan: PlanState | null;
  activePlanId: string | null;
  baseline?: BaselineView | null;
  error: boolean;
}

const EMPTY: CoachingCache = { userId: null, goal: null, plan: null, activePlanId: null, error: false };

/** The signed-in athlete's saved goal and accepted plan, kept for offline workouts. */
export const useCoachingCache = create<CoachingCache>()(
  persist(() => ({ ...EMPTY }), {
    name: 'paddleerg-coaching-targets',
    storage: createJSONStorage(() => AsyncStorage),
    partialize: ({ userId, goal, plan, activePlanId, baseline }) => ({
      userId,
      goal,
      plan,
      activePlanId,
      baseline,
    }),
  })
);

export function clearCoachingCache(): void {
  useCoachingCache.setState({ ...EMPTY });
}

export function rememberCoaching(
  userId: string,
  partial: Partial<Pick<CoachingCache, 'goal' | 'plan' | 'activePlanId' | 'baseline' | 'error'>>
): void {
  if (currentUserId() !== userId) return;
  useCoachingCache.setState((state) => ({
    ...(state.userId === userId ? state : { ...EMPTY, userId }),
    ...partial,
  }));
}
