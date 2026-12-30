import { router } from 'expo-router';
import { isBaselineTest } from '@paddleerg/shared';
import { usePlanFollow } from '@/src/account/planFollow';
import { useSafetyGate } from '@/src/safety/gate';
import { useWorkoutStore } from '@/src/store/workoutStore';
import type { StructuredWorkout } from './core/format';
import { primeCues } from './cues';
import {
  startBlock,
  startNotice,
  workoutNeedsErg,
  workoutNeedsHr,
  type StartBlock,
} from './startRequirement';

/** Starting needs the devices that workout uses, and no session already open. */
export function useStartWorkout(): {
  sessionBlocked: boolean;
  blockFor: (workout: StructuredWorkout | null) => StartBlock | null;
  noticeFor: (workout: StructuredWorkout | null) => string | undefined;
  start: (workout: StructuredWorkout, planSessionId?: string | null) => void;
  startFreePaddle: () => void;
} {
  const ergConnected = useWorkoutStore((s) => s.connection === 'connected');
  const hrConnected = useWorkoutStore((s) => s.hrConnection === 'connected');
  const idle = useWorkoutStore((s) => s.phase === 'idle');
  const leadIn = useWorkoutStore((s) => s.leadIn);
  const startStructuredWorkout = useWorkoutStore((s) => s.startStructuredWorkout);
  const startWorkout = useWorkoutStore((s) => s.startWorkout);
  const sessionBlocked = !idle || Boolean(leadIn);
  const blockFor = (workout: StructuredWorkout | null) =>
    startBlock({
      sessionBlocked,
      needsErg: workoutNeedsErg(workout),
      needsHr: workoutNeedsHr(workout),
      ergConnected,
      hrConnected,
    });
  const openLive = () => router.push('/workout');
  const devicesReady = (workout: StructuredWorkout | null) => {
    const state = useWorkoutStore.getState();
    return (
      startBlock({
        sessionBlocked: state.phase !== 'idle' || Boolean(state.leadIn),
        needsErg: workoutNeedsErg(workout),
        needsHr: workoutNeedsHr(workout),
        ergConnected: state.connection === 'connected',
        hrConnected: state.hrConnection === 'connected',
      }) == null
    );
  };
  return {
    sessionBlocked,
    blockFor,
    noticeFor: (workout) => startNotice(blockFor(workout)),
    start: (workout, planSessionId) => {
      if (!devicesReady(workout)) return;
      void useSafetyGate.getState().requestStart(
        () => {
          if (!devicesReady(workout)) return;
          usePlanFollow.getState().setSessionId(planSessionId ?? null);
          primeCues();
          startStructuredWorkout(workout);
          openLive();
        },
        isBaselineTest(workout) ? workout.coaching?.test : undefined
      );
    },
    startFreePaddle: () => {
      if (!devicesReady(null)) return;
      void useSafetyGate.getState().requestStart(() => {
        if (!devicesReady(null)) return;
        usePlanFollow.getState().setSessionId(null);
        primeCues();
        startWorkout();
        openLive();
      });
    },
  };
}
