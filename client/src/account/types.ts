import type { LiveMetrics } from '@/src/ble/types';
import type { WorkoutCalculated } from '@/src/metrics/workoutCalculated';
import type { HeartRateSource, WorkoutPause } from '@/src/store/workoutRecord';
import type { StructuredResult } from '@/src/workouts/core/engine';

/** Shapes of the account API. They must match `server/src/account/schema.ts`. */

export interface AccountSummary {
  formatVersion: number;
  appVersion: string | null;
  source: 'paddleerg' | 'file';
  sportType: string | null;
  startedAt: number;
  endedAt: number;
  timeZone: string | null;
  activeSeconds: number;
  /** `unverified` totals can include metres from before Start. */
  totalsFrom: 'session' | 'samples' | 'unverified';
  distanceMeters: number | null;
  strokeCount: number | null;
  energyKcal: number | null;
  averagePaceSecondsPer500m: number | null;
  /** Fastest average over one minute. */
  bestPaceSecondsPer500m: number | null;
  averagePowerWatts: number | null;
  bestPowerWatts: number | null;
  averageStrokeRateSpm: number | null;
  bestStrokeRateSpm: number | null;
  heartRateSource: HeartRateSource | null;
  averageHeartRateBpm: number | null;
  maxHeartRateBpm: number | null;
  heartRateGoodShare: number | null;
  ergName: string | null;
  resistanceLevel: number | null;
  plannedName: string | null;
}

export type Calculated = WorkoutCalculated | { version: 1; effort: WorkoutCalculated['effort'] };

export interface WorkoutDetail {
  pauses: WorkoutPause[];
  structured: StructuredResult | null;
  bands: ({ version: number } & Record<string, unknown>) | null;
}

export interface WorkoutUpload {
  summary: AccountSummary;
  effortRating: number | null;
  notes: string | null;
  excludedFromBands: boolean;
  calculated: Calculated | null;
  detail: WorkoutDetail;
  sampleCount: number;
}

export interface AccountWorkout extends Omit<WorkoutUpload, 'detail'> {
  id: string;
  savedAt: number | null;
  sampleChunks: number;
}

export type AccountWorkoutWithDetail = AccountWorkout & { detail: WorkoutDetail | null };

export type SampleColumn =
  | 'elapsedSeconds'
  | 'distanceMeters'
  | 'strokeRateSpm'
  | 'strokeCount'
  | 'instantaneousPaceSecondsPer500m'
  | 'instantaneousPowerWatts'
  | 'totalEnergyKcal'
  | 'heartRateBpm'
  | 'resistanceLevel';

export type SampleChunk = { t: number[] } & Partial<
  Record<SampleColumn & keyof LiveMetrics, (number | null)[]>
>;

export type UploadStatus =
  | { status: 'complete' }
  | { status: 'pending'; uploadId: string; samplesPerChunk: number; missingChunks: number[] };
