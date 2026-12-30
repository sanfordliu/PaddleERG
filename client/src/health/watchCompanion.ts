import { Platform } from 'react-native';
import { requestWatchSessionAccess } from '@/src/health/healthKit';
import {
  addWatchHeartRateListener,
  addWatchSessionListener,
  isWatchCompanionAvailable,
  sendWatchCommand,
  startWatchApp,
} from '../../modules/paddleerg-watch';

export function liveWatchHeartRateSupported(
  os: string = Platform.OS,
  isPad: boolean = Boolean((Platform as { isPad?: boolean }).isPad)
): boolean {
  return os === 'ios' && !isPad;
}

export async function beginWatchWorkoutIfAvailable(
  onBpm: (bpm: number) => void
): Promise<{ stop: () => void } | null> {
  if (!liveWatchHeartRateSupported() || !isWatchCompanionAvailable()) return null;
  await requestWatchSessionAccess();
  const heart = addWatchHeartRateListener(onBpm);
  const session = addWatchSessionListener(() => {});
  try {
    await startWatchApp();
  } catch {
    // A missing or unpaired Watch should not block the phone workout.
  }
  return {
    stop() {
      heart.remove();
      session.remove();
      void sendWatchCommand('end');
    },
  };
}

export async function pauseWatchWorkout(): Promise<void> {
  if (!liveWatchHeartRateSupported()) return;
  await sendWatchCommand('pause');
}

export async function resumeWatchWorkout(): Promise<void> {
  if (!liveWatchHeartRateSupported()) return;
  await sendWatchCommand('resume');
}
