import Constants from 'expo-constants';
import type { SampleChunk, SampleColumn, WorkoutUpload } from '@/src/account/types';
import type { LiveMetrics, WorkoutSample } from '@/src/ble/types';
import { heartRateSummary, totalFromSamples } from '@/src/metrics/trainingEfforts';
import { summarizeCalculated, type WorkoutBands } from '@/src/metrics/workoutCalculated';
import type { SavedWorkout } from '@/src/store/workoutRecord';
import { averagePace, isPlausibleHeartRate } from '@/src/workouts/core/engine';

/** Limits of the account API. Anything over them is thinned, so a real workout is never refused. */
const MAX_SAMPLES = 86_400;
const MAX_PAUSES = 2000;

const COLUMNS: readonly SampleColumn[] = [
  'elapsedSeconds',
  'distanceMeters',
  'strokeRateSpm',
  'strokeCount',
  'instantaneousPaceSecondsPer500m',
  'instantaneousPowerWatts',
  'totalEnergyKcal',
  'heartRateBpm',
  'resistanceLevel',
];

const number = (value: number | null | undefined): number | null =>
  value != null && Number.isFinite(value) && value > -1e6 && value < 1e9 ? value : null;

function thin<T>(items: readonly T[], max: number): readonly T[] {
  if (items.length <= max) return items;
  return Array.from({ length: max }, (_, i) => items[Math.floor((i * items.length) / max)]);
}

/** Workouts from before the format was versioned can hold incomplete samples. */
export function uploadSamples(workout: SavedWorkout): readonly WorkoutSample[] {
  return thin(
    workout.samples.filter((s) => s?.metrics && Number.isFinite(s.t) && s.t >= 0),
    MAX_SAMPLES
  );
}

export function sampleChunk(
  samples: readonly WorkoutSample[],
  index: number,
  perChunk: number
): SampleChunk {
  const part = samples.slice(index * perChunk, (index + 1) * perChunk);
  const chunk: SampleChunk = { t: part.map((s) => s.t) };
  for (const key of COLUMNS) {
    if (part.some((s) => number(s.metrics[key]) != null)) {
      chunk[key] = part.map((s) => number(s.metrics[key]));
    }
  }
  return chunk;
}

function readings(samples: readonly WorkoutSample[], key: keyof LiveMetrics) {
  const values = samples.map((s) => number(s.metrics[key])).filter((v) => v != null);
  if (!values.length) return { average: null, best: null };
  return {
    average: values.reduce((sum, v) => sum + v, 0) / values.length,
    best: values.reduce((max, v) => Math.max(max, v), -Infinity),
  };
}

/** Steps see every reading, and samples only one a second, so a short peak can be in a step alone. */
function maxHeartRate(fromSamples: number | null, structured: SavedWorkout['structured']) {
  const peaks = [fromSamples, ...(structured?.steps ?? []).map((s) => s.maxHeartRateBpm)];
  const real = peaks.filter(isPlausibleHeartRate);
  return real.length ? Math.max(...real) : null;
}

type Totals = Pick<
  WorkoutUpload['summary'],
  'totalsFrom' | 'distanceMeters' | 'strokeCount' | 'energyKcal' | 'averagePaceSecondsPer500m'
>;

function sessionTotals(workout: SavedWorkout, samples: readonly WorkoutSample[]): Totals {
  const { metrics, pauses, version } = workout;
  const asSaved = {
    distanceMeters: number(metrics.distanceMeters),
    strokeCount: number(metrics.strokeCount),
    energyKcal: number(metrics.totalEnergyKcal),
    averagePaceSecondsPer500m: number(metrics.averagePaceSecondsPer500m),
  };
  if (version >= 2) return { totalsFrom: 'session', ...asSaved };

  const source = { samples, pauses };
  const distanceMeters = totalFromSamples(source, 'distanceMeters');
  if (distanceMeters == null && asSaved.distanceMeters != null) {
    return { totalsFrom: 'unverified', ...asSaved };
  }
  return {
    totalsFrom: 'samples',
    distanceMeters,
    strokeCount: totalFromSamples(source, 'strokeCount'),
    energyKcal: totalFromSamples(source, 'totalEnergyKcal'),
    averagePaceSecondsPer500m: averagePace(metrics.elapsedSeconds ?? 0, distanceMeters ?? 0),
  };
}

/** Everything the account stores about a workout except its samples. */
export function toUpload(workout: SavedWorkout): WorkoutUpload {
  const { metrics, context, structured } = workout;
  const samples = uploadSamples(workout);
  const heartRate = heartRateSummary(samples);
  const calculated = summarizeCalculated({
    ...workout,
    samples,
    bands: (context?.bands ?? null) as WorkoutBands | null,
    activeSeconds: number(metrics.elapsedSeconds) ?? 0,
    averageHeartRateBpm: heartRate?.average ?? null,
  });
  const power = readings(samples, 'instantaneousPowerWatts');
  const strokeRate = readings(samples, 'strokeRateSpm');
  const bestMinute = calculated.effort.bestSpeed[60];
  return {
    summary: {
      formatVersion: workout.version,
      appVersion: Constants.expoConfig?.version?.slice(0, 40) ?? null,
      source: 'paddleerg',
      sportType: workout.sportType,
      startedAt: Math.max(0, workout.startedAt),
      endedAt: Math.max(0, workout.endedAt),
      timeZone: context?.timeZone ?? null,
      activeSeconds: number(metrics.elapsedSeconds) ?? 0,
      ...sessionTotals(workout, samples),
      bestPaceSecondsPer500m: bestMinute ? 500 / bestMinute : null,
      averagePowerWatts: power.average,
      bestPowerWatts: power.best,
      averageStrokeRateSpm: strokeRate.average,
      bestStrokeRateSpm: strokeRate.best,
      heartRateSource: workout.heartRateSource,
      averageHeartRateBpm: heartRate?.average ?? null,
      maxHeartRateBpm: maxHeartRate(heartRate?.max ?? null, structured),
      heartRateGoodShare: heartRate?.goodShare ?? null,
      ergName: context?.ergName?.slice(0, 100) ?? null,
      resistanceLevel: number(metrics.resistanceLevel),
      plannedName: structured?.workout.name ?? null,
    },
    effortRating: workout.effortRating,
    notes: null,
    excludedFromBands: false,
    calculated: structured?.workout.coaching ? { ...calculated, coached: true } : calculated,
    detail: {
      pauses: [...thin(workout.pauses, MAX_PAUSES)],
      structured: structured ?? null,
      bands: context?.bands ?? null,
    },
    sampleCount: samples.length,
  };
}
