import type { WorkoutSample } from '@/src/ble/types';
import { evaluateHrZone, type HrZonesConfig } from '@/src/metrics/bands';
import {
  activeDistanceBySecond,
  summarizeEffort,
  type WorkoutEffort,
} from '@/src/metrics/trainingEfforts';
import { isPlausibleHeartRate } from '@/src/workouts/core/engine';

/** Bumped when a stored result must be worked out again from the samples. */
export const CALCULATION_VERSION = 2;

export const HR_BANDS = ['below', 'zone1', 'zone2', 'zone3', 'zone4', 'zone5', 'unknown'] as const;
export const PACE_BANDS = ['below', 'easy', 'steady', 'threshold', 'hard', 'above', 'unknown'] as const;

export type HrBand = (typeof HR_BANDS)[number];
export type PaceBandName = (typeof PACE_BANDS)[number];

export interface TimeInBand {
  heartRate: Record<HrBand, number>;
  pace: Record<PaceBandName, number>;
}

export interface SessionLoad {
  value: number;
  /** How the number was made, so a later version can rebuild or replace it. */
  method: 'effort' | 'heartRate' | 'duration';
}

export interface WorkoutCalculated {
  version: typeof CALCULATION_VERSION;
  effort: WorkoutEffort;
  timeInBand: TimeInBand;
  sessionLoad: SessionLoad;
  /** The workout belongs to a plan with baseline testing. */
  coached?: boolean;
}

export interface WorkoutBands {
  maxHrBpm?: number | null;
  thresholdPaceSecondsPer500m?: number | null;
  hrZones?: HrZonesConfig | null;
}

interface CalculatedSource {
  id: string;
  sportType: WorkoutEffort['sportType'];
  endedAt: number;
  effortRating: number | null;
  samples: readonly WorkoutSample[];
  pauses: readonly { startedAt: number; endedAt: number }[];
  bands?: WorkoutBands | null;
  activeSeconds: number;
  averageHeartRateBpm: number | null;
}

const zeros = <K extends string>(keys: readonly K[]): Record<K, number> =>
  Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;

function heartRateBand(bpm: number | undefined, bands: WorkoutBands | null | undefined): HrBand {
  const maxHr = bands?.maxHrBpm;
  const zones = bands?.hrZones;
  if (bpm == null || !isPlausibleHeartRate(bpm) || maxHr == null || maxHr <= 0 || !zones) {
    return 'unknown';
  }
  const zone = evaluateHrZone(bpm, zones, maxHr);
  if (zone == null) return bpm < maxHr * ((zones.zoneLowerPct[0] ?? 50) / 100) ? 'below' : 'unknown';
  return `zone${zone}`;
}

function paceBand(speed: number | null, thresholdPace: number | null | undefined): PaceBandName {
  if (speed == null || speed <= 0 || thresholdPace == null || thresholdPace <= 0) return 'unknown';
  const share = speed / (500 / thresholdPace);
  if (share < 0.8) return 'below';
  if (share < 0.9) return 'easy';
  if (share < 0.96) return 'steady';
  if (share < 1.02) return 'threshold';
  if (share <= 1.1) return 'hard';
  return 'above';
}

/** Seconds spent in each heart-rate zone and pace band, using the bands from that workout. */
export function timeInBand(
  samples: readonly WorkoutSample[],
  pauses: CalculatedSource['pauses'],
  bands: WorkoutBands | null | undefined
): TimeInBand {
  const heartRate = zeros(HR_BANDS);
  const pace = zeros(PACE_BANDS);
  const distance = activeDistanceBySecond({ samples, pauses });
  const bySecond = new Map<number, WorkoutSample>();
  for (const sample of samples) {
    const second = sample.metrics.elapsedSeconds;
    if (second == null || !Number.isFinite(second)) continue;
    bySecond.set(Math.floor(second), sample);
  }
  const last = Math.max(0, distance.length - 1);
  for (let second = 1; second <= last; second++) {
    const sample = bySecond.get(second) ?? bySecond.get(second - 1);
    heartRate[heartRateBand(sample?.metrics.heartRateBpm, bands)] += 1;
    const speed = distance[second] - distance[second - 1];
    pace[paceBand(speed > 0 ? speed : null, bands?.thresholdPaceSecondsPer500m)] += 1;
  }
  return { heartRate, pace };
}

/**
 * Session load for later weekly limits. Effort rating times minutes when the athlete rated the
 * workout; otherwise heart-rate share of maximum, scaled to the same 0–10 range; otherwise minutes.
 */
export function sessionLoad(
  activeSeconds: number,
  effortRating: number | null,
  averageHeartRateBpm: number | null,
  maxHrBpm: number | null | undefined
): SessionLoad {
  const minutes = Math.max(0, activeSeconds) / 60;
  if (effortRating != null) return { value: effortRating * minutes, method: 'effort' };
  if (averageHeartRateBpm != null && maxHrBpm != null && maxHrBpm > 0) {
    return {
      value: minutes * (averageHeartRateBpm / maxHrBpm) * 10,
      method: 'heartRate',
    };
  }
  return { value: minutes, method: 'duration' };
}

/** Best efforts, time in each band and session load, stored with the workout so lists need no samples. */
export function summarizeCalculated(source: CalculatedSource): WorkoutCalculated {
  return {
    version: CALCULATION_VERSION,
    effort: summarizeEffort(source),
    timeInBand: timeInBand(source.samples, source.pauses, source.bands),
    sessionLoad: sessionLoad(
      source.activeSeconds,
      source.effortRating,
      source.averageHeartRateBpm,
      source.bands?.maxHrBpm
    ),
  };
}
