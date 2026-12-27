import type { LiveMetrics, WorkoutSample } from '@/src/ble/types';
import type { StravaSportType } from '@/src/strava/config';
import { isPlausibleHeartRate } from '@/src/workouts/core/engine';

/** Best-effort lengths in seconds. */
export const EFFORT_DURATIONS = [60, 180, 300, 480, 600, 900, 1200, 1800] as const;
export type EffortDuration = (typeof EFFORT_DURATIONS)[number];

/** Shortest effort that says something about the pace a paddler can hold. */
export const SUSTAINED_SECONDS = 600;

/** What the bands need from one workout, small enough to keep long after its samples. */
export interface WorkoutEffort {
  id: string;
  sportType: StravaSportType | null;
  endedAt: number;
  effortRating: number | null;
  activeSeconds: number;
  /** Fastest average speed over each length, in metres per second. */
  bestSpeed: Partial<Record<EffortDuration, number>>;
  /** Whether the best 10 minutes were one continuous effort, not intervals with rests. */
  even: boolean;
  /** Average heart rate over the best 10 minutes. */
  sustainedHr: number | null;
  /** Highest heart rate held for 10 seconds. */
  peakHr: number | null;
}

interface EffortSource {
  id: string;
  sportType: StravaSportType | null;
  endedAt: number;
  effortRating: number | null;
  samples: readonly WorkoutSample[];
  pauses: readonly { startedAt: number; endedAt: number }[];
}

type CounterKey = 'distanceMeters' | 'strokeCount' | 'totalEnergyKcal';

/**
 * Most a counter can rise in a second of real paddling. More is a counter jump. The distance limit
 * is faster than any paddled or rowed boat.
 */
const MAX_PER_SECOND: Record<CounterKey, number> = {
  distanceMeters: 7.5,
  strokeCount: 5,
  totalEnergyKcal: 5,
};
/** A heart rate this long without a single beat of change is a frozen sensor. */
const STUCK_HR_SECONDS = 120;
const MAX_HR_GAP_SECONDS = 5;
const MIN_GOOD_HR_SHARE = 0.8;
const PEAK_HR_SECONDS = 10;
/** Slowest minute as a share of the average. Rests between intervals fall well below it. */
const EVEN_SHARE = 0.8;

/**
 * What a counter reached by each second of active time, from changes between readings only. The
 * session total is never used, because it can include metres from before Start or during a pause.
 */
function counterBySecond(
  { samples, pauses }: Pick<EffortSource, 'samples' | 'pauses'>,
  key: CounterKey
): number[] {
  const out = [0];
  let last: { t: number; second: number; value: number } | null = null;
  let total = 0;
  /** After a pause, the first reading can still hold the old distance, so skip the first change. */
  let resuming = false;
  for (const { t, metrics } of samples) {
    const { elapsedSeconds } = metrics;
    const value = metrics[key];
    if (elapsedSeconds == null || value == null) continue;
    const second = Math.floor(elapsedSeconds);
    if (last && second <= last.second) continue;
    if (last) {
      const from = last;
      const gained = value - from.value;
      const seconds = second - from.second;
      const paused = pauses.some((p) => p.endedAt > from.t && p.startedAt < t);
      const valid = !paused && !resuming && gained > 0 && gained / seconds <= MAX_PER_SECOND[key];
      const real = valid ? gained : 0;
      if (paused) resuming = true;
      else if (gained !== 0) resuming = false;
      for (let i = 1; i <= seconds; i++) out[from.second + i] = total + (real * i) / seconds;
      total += real;
    } else {
      for (let i = 0; i <= second; i++) out[i] = 0;
    }
    last = { t, second, value };
  }
  return out;
}

/** Distance at each second of active time, ignoring pauses, jumps and metres from before Start. */
export function activeDistanceBySecond(
  source: { samples: readonly WorkoutSample[]; pauses: EffortSource['pauses'] }
): number[] {
  return counterBySecond(source, 'distanceMeters');
}

/** Session total worked out again from the samples, or null when they do not have the reading. */
export function totalFromSamples(
  source: { samples: readonly WorkoutSample[]; pauses: EffortSource['pauses'] },
  key: CounterKey & keyof LiveMetrics
): number | null {
  if (!source.samples.some((s) => s.metrics[key] != null)) return null;
  const totals = counterBySecond(source, key);
  return totals[totals.length - 1];
}

function bestWindow(distance: readonly number[], seconds: number): { start: number; speed: number } | null {
  let best: { start: number; speed: number } | null = null;
  for (let start = 0; start + seconds < distance.length; start++) {
    const speed = (distance[start + seconds] - distance[start]) / seconds;
    if (speed > 0 && (!best || speed > best.speed)) best = { start, speed };
  }
  return best;
}

function isEven(distance: readonly number[], start: number, speed: number): boolean {
  for (let s = start; s + 60 <= start + SUSTAINED_SECONDS; s++) {
    if ((distance[s + 60] - distance[s]) / 60 < speed * EVEN_SHARE) return false;
  }
  return true;
}

type HrReading = { second: number; bpm: number };

/**
 * Heart rate once a second. `plausible` leaves out zeros and impossible values. `good` also leaves
 * out frozen stretches, and `share` is how much of the whole is good.
 */
function heartRateReadings(samples: readonly WorkoutSample[]): {
  plausible: HrReading[];
  good: HrReading[];
  share: number;
} {
  const readings: HrReading[] = [];
  let lastSecond = -1;
  for (const { metrics } of samples) {
    if (metrics.elapsedSeconds == null) continue;
    const second = Math.floor(metrics.elapsedSeconds);
    if (second <= lastSecond) continue;
    lastSecond = second;
    readings.push({ second, bpm: metrics.heartRateBpm ?? 0 });
  }
  const good: HrReading[] = [];
  for (let i = 0; i < readings.length; ) {
    let end = i;
    while (end + 1 < readings.length && readings[end + 1].bpm === readings[i].bpm) end++;
    const { bpm } = readings[i];
    const stuck = readings[end].second - readings[i].second >= STUCK_HR_SECONDS;
    if (!stuck && isPlausibleHeartRate(bpm)) good.push(...readings.slice(i, end + 1));
    i = end + 1;
  }
  return {
    plausible: readings.filter((r) => isPlausibleHeartRate(r.bpm)),
    good,
    share: readings.length ? good.length / readings.length : 0,
  };
}

/** Heart rate the bands can trust, or empty when too much of it is bad. */
function cleanHeartRate(samples: readonly WorkoutSample[]): HrReading[] {
  const { good, share } = heartRateReadings(samples);
  return share >= MIN_GOOD_HR_SHARE ? good : [];
}

export interface HeartRateSummary {
  average: number;
  max: number;
  /** Share of readings that were usable, from 0 to 1. */
  goodShare: number;
}

/**
 * What to show for a workout. Unlike the bands, it keeps frozen stretches, because step results do
 * too: without them, a step's average could be above the workout's max.
 */
export function heartRateSummary(samples: readonly WorkoutSample[]): HeartRateSummary | null {
  const { plausible, share } = heartRateReadings(samples);
  if (!plausible.length) return null;
  return {
    average: Math.round(plausible.reduce((sum, r) => sum + r.bpm, 0) / plausible.length),
    max: plausible.reduce((max, r) => Math.max(max, r.bpm), 0),
    goodShare: share,
  };
}

/** Highest value the heart rate stayed at or above for 10 seconds, so a brief spike cannot count. */
function heldPeak(readings: readonly HrReading[]): number | null {
  let peak: number | null = null;
  for (let i = 0; i < readings.length; i++) {
    let low = readings[i].bpm;
    for (let j = i + 1; j < readings.length; j++) {
      if (readings[j].second - readings[j - 1].second > MAX_HR_GAP_SECONDS) break;
      low = Math.min(low, readings[j].bpm);
      if (readings[j].second - readings[i].second >= PEAK_HR_SECONDS) {
        if (peak == null || low > peak) peak = low;
        break;
      }
    }
  }
  return peak;
}

export function summarizeEffort(workout: EffortSource): WorkoutEffort {
  const distance = counterBySecond(workout, 'distanceMeters');
  const bestSpeed: WorkoutEffort['bestSpeed'] = {};
  for (const seconds of EFFORT_DURATIONS) {
    const best = bestWindow(distance, seconds);
    if (best) bestSpeed[seconds] = best.speed;
  }
  const sustained = bestWindow(distance, SUSTAINED_SECONDS);
  const hr = cleanHeartRate(workout.samples);
  const during = sustained
    ? hr.filter((r) => r.second >= sustained.start && r.second <= sustained.start + SUSTAINED_SECONDS)
    : [];
  return {
    id: workout.id,
    sportType: workout.sportType,
    endedAt: workout.endedAt,
    effortRating: workout.effortRating,
    activeSeconds: distance.length - 1,
    bestSpeed,
    even: sustained != null && isEven(distance, sustained.start, sustained.speed),
    sustainedHr: during.length
      ? Math.round(during.reduce((sum, r) => sum + r.bpm, 0) / during.length)
      : null,
    peakHr: heldPeak(hr),
  };
}
