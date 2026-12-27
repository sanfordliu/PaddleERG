import { create } from 'zustand';

interface PlanFollowState {
  sessionId: string | null;
  setSessionId: (sessionId: string | null) => void;
}

/** Remembers the planned session that was started, so finishing it can advance the plan. */
export const usePlanFollow = create<PlanFollowState>((set) => ({
  sessionId: null,
  setSessionId: (sessionId) => set({ sessionId }),
}));
