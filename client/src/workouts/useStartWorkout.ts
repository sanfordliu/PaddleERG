import { router } from 'expo-router';
import { isBaselineTest } from '@paddleerg/shared';
import { usePlanFollow } from '@/src/account/planFollow';
import { useSafetyGate } from '@/src/safety/gate';
import { useWorkoutStore } from '@/src/store/workoutStore';
import type { StructuredWorkout } from './core/format';
import { primeCues } from './cues';

/** Starting needs a connected erg and no session already open. */
export function useStartWorkout(): {
  /** Why a workout cannot start now, or null if it can. */
  blocked: 'erg' | 'session' | null;
  start: (workout: StructuredWorkout, planSessionId?: string | null) => void;
  startFreePaddle: () => void;
} {
  const connected = useWorkoutStore((s) => s.connection === 'connected');
  const idle = useWorkoutStore((s) => s.phase === 'idle');
  const leadIn = useWorkoutStore((s) => s.leadIn);
  const startStructuredWorkout = useWorkoutStore((s) => s.startStructuredWorkout);
  const startWorkout = useWorkoutStore((s) => s.startWorkout);
  const openLive = () => router.push('/workout');
  return {
    blocked: !idle || leadIn ? 'session' : !connected ? 'erg' : null,
    start: (workout, planSessionId) => {
      if (useWorkoutStore.getState().connection !== 'connected') return;
      void useSafetyGate.getState().requestStart(
        () => {
          if (useWorkoutStore.getState().connection !== 'connected') return;
          usePlanFollow.getState().setSessionId(planSessionId ?? null);
          primeCues();
          startStructuredWorkout(workout);
          openLive();
        },
        isBaselineTest(workout) ? workout.coaching?.test : undefined
      );
    },
    startFreePaddle: () => {
      if (useWorkoutStore.getState().connection !== 'connected') return;
      void useSafetyGate.getState().requestStart(() => {
        if (useWorkoutStore.getState().connection !== 'connected') return;
        usePlanFollow.getState().setSessionId(null);
        primeCues();
        startWorkout();
        openLive();
      });
    },
  };
}
