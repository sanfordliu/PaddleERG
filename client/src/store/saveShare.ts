import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LiveMetrics, WorkoutSample } from '@/src/ble/types';
import type { StravaSportType } from '@/src/strava/config';

const AWAITING_SHARE_KEY = 'paddleerg-awaiting-share';

export async function setAwaitingShareAfterConnect(awaiting: boolean): Promise<void> {
  if (awaiting) await AsyncStorage.setItem(AWAITING_SHARE_KEY, '1');
  else await AsyncStorage.removeItem(AWAITING_SHARE_KEY);
}

export async function getAwaitingShareAfterConnect(): Promise<boolean> {
  return (await AsyncStorage.getItem(AWAITING_SHARE_KEY)) === '1';
}

export interface SavedWorkoutSharePayload {
  name: string;
  startedAt: number;
  endedAt: number;
  metrics: LiveMetrics;
  samples: WorkoutSample[];
  sportType: StravaSportType;
}

/** After a successful save, upload immediately when Share is on. */
export function shouldShareOnSave(sessionSaved: boolean, shareEnabled: boolean): boolean {
  return sessionSaved && shareEnabled;
}

export function sharePayloadFromSummary(
  workout: {
    startedAt: number;
    endedAt: number;
    metrics: LiveMetrics;
    samples: WorkoutSample[];
  },
  sportType: StravaSportType
): SavedWorkoutSharePayload {
  return {
    name: `paddleerg ${new Date(workout.startedAt).toLocaleString()}`,
    startedAt: workout.startedAt,
    endedAt: workout.endedAt,
    metrics: workout.metrics,
    samples: workout.samples,
    sportType,
  };
}

export function shareStatusTone(status: string): 'error' | 'success' | 'info' {
  if (/error|fail/i.test(status)) return 'error';
  if (/uploaded|connected/i.test(status)) return 'success';
  return 'info';
}

export function friendlyShareStatus(status: string): string {
  if (status === 'Uploading to Strava…') return 'Uploading to Strava…';
  const uploaded = status.match(/^Uploaded activity #(\d+)/);
  if (uploaded) return `Uploaded to Strava (activity ${uploaded[1]}).`;
  if (status.startsWith('Upload error:')) {
    return status.replace(/^Upload error:\s*/i, '');
  }
  if (status.startsWith('Upload status:')) {
    return status.replace(/^Upload status:\s*/i, '');
  }
  return status;
}

export function shareUploadSucceeded(status: string | null): boolean {
  return !!status && /^Uploaded activity #\d+/.test(status);
}

export function shareUploadInProgress(status: string | null): boolean {
  return status === 'Uploading to Strava…';
}

/** After a saved share-on workout, offer another upload until Strava accepts it. */
export function shouldOfferShareRetry(
  sessionSaved: boolean,
  shareEnabled: boolean,
  connected: boolean,
  status: string | null
): boolean {
  return (
    sessionSaved &&
    shareEnabled &&
    connected &&
    !shareUploadInProgress(status) &&
    !shareUploadSucceeded(status)
  );
}

/** Start the Strava upload for a just-saved workout. Errors are surfaced via store status. */
export async function shareSavedWorkout(
  workout: {
    startedAt: number;
    endedAt: number;
    metrics: LiveMetrics;
    samples: WorkoutSample[];
  },
  sportType: StravaSportType,
  shareWorkout: (payload: SavedWorkoutSharePayload) => Promise<unknown>
): Promise<void> {
  await shareWorkout(sharePayloadFromSummary(workout, sportType));
}
