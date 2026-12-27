import { useEffect } from 'react';
import { useStravaStore } from '@/src/store/stravaStore';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { useWorkoutEffects } from '@/src/workouts/useWorkoutEffects';

/** Keeps reconnect, Strava hydrate, cues and keep-awake running off Home. */
export function WorkoutRuntime() {
  useWorkoutEffects();
  const hydrate = useStravaStore((s) => s.hydrate);
  const beginAutoReconnect = useWorkoutStore((s) => s.beginAutoReconnect);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    beginAutoReconnect();
  }, [beginAutoReconnect]);

  return null;
}
