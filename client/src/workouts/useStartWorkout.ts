import { router } from 'expo-router';
import { useSafetyGate } from '@/src/safety/gate';
import { useWorkoutStore } from '@/src/store/workoutStore';
import type { StructuredWorkout } from './core/format';
import { primeCues } from './cues';

/** Starting needs a connected erg and no session already open. */
export function useStartWorkout(): {
  /** Why a workout cannot start now, or null if it can. */
  blocked: 'erg' | 'session' | null;
  start: (workout: StructuredWorkout) => void;
} {
  const connected = useWorkoutStore((s) => s.connection === 'connected');
  const idle = useWorkoutStore((s) => s.phase === 'idle');
  const startStructuredWorkout = useWorkoutStore((s) => s.startStructuredWorkout);
  return {
    blocked: !idle ? 'session' : !connected ? 'erg' : null,
    start: (workout) => {
      void useSafetyGate.getState().requestStart(() => {
        primeCues();
        startStructuredWorkout(workout);
        router.dismissTo('/workout');
      });
    },
  };
}
