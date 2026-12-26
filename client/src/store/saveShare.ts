import type { LiveMetrics, WorkoutSample } from '@/src/ble/types';
import type { StravaSportType } from '@/src/strava/config';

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
