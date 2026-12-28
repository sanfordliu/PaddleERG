import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { PlanState } from '@/src/account/plan';
import { currentUserId } from '@/src/store/authStore';

interface CoachingCache {
  userId: string | null;
  goal: string | null;
  plan: PlanState | null;
  error: boolean;
}

const EMPTY: CoachingCache = { userId: null, goal: null, plan: null, error: false };

/** The signed-in athlete's saved goal and accepted plan, kept for offline workouts. */
export const useCoachingCache = create<CoachingCache>()(
  persist(() => ({ ...EMPTY }), {
    name: 'paddleerg-coaching-targets',
    storage: createJSONStorage(() => AsyncStorage),
    partialize: ({ userId, goal, plan }) => ({ userId, goal, plan }),
  })
);

export function clearCoachingCache(): void {
  useCoachingCache.setState({ ...EMPTY });
}

export function rememberCoaching(
  userId: string,
  partial: Partial<Pick<CoachingCache, 'goal' | 'plan' | 'error'>>
): void {
  if (currentUserId() !== userId) return;
  useCoachingCache.setState((state) => ({
    ...(state.userId === userId ? state : { ...EMPTY, userId }),
    ...partial,
  }));
}
