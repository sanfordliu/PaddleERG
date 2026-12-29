import { Notice } from '@/src/components/Notice';
import { ERG_START_NOTICE } from '@/src/workouts/deviceReconnect';
import { useStartWorkout } from '@/src/workouts/useStartWorkout';

/** Home notice while a workout cannot start. The header Connect ERG button stays the way to connect. */
export function ErgStartNotice() {
  const { blocked } = useStartWorkout();
  if (blocked !== 'erg') return null;
  return <Notice message={ERG_START_NOTICE} />;
}
