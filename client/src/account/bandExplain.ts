import { ageFromBirthYear, resolveMaxHr } from '@/src/metrics/bandDefaults';
import { hrZoneRanges, HR_ZONE_NAMES, type HrZonesConfig } from '@/src/metrics/bands';
import {
  paceBands,
  recentCounts,
  type TrainingContext,
  type TrainingState,
} from '@/src/metrics/trainingBands';
import type { StravaSportType } from '@/src/strava/config';

export type AgeRange =
  | 'under-20'
  | '20-29'
  | '30-39'
  | '40-49'
  | '50-59'
  | '60-69'
  | '70-plus';

export function ageRangeOf(birthYear: number | null, now = new Date()): AgeRange | null {
  const age = ageFromBirthYear(birthYear, now);
  if (age == null) return null;
  if (age < 20) return 'under-20';
  if (age < 30) return '20-29';
  if (age < 40) return '30-39';
  if (age < 50) return '40-49';
  if (age < 60) return '50-59';
  if (age < 70) return '60-69';
  return '70-plus';
}

export interface BandExplainPayload {
  sport: StravaSportType;
  paceStatus: 'starting' | 'out_of_date' | 'confident' | 'cautious';
  thresholdPaceSecondsPer500m: number | null;
  paceBands: { name: 'Easy' | 'Steady' | 'Threshold' | 'Hard'; fastSecondsPer500m: number; slowSecondsPer500m: number }[];
  maxHeartRateBpm: number | null;
  maxHeartRateSource: 'user' | 'measured' | 'age' | null;
  ageRange: AgeRange | null;
  heartRateZones: { zone: number; name: string; lowBpm: number; highBpm: number | null }[];
  recentWorkouts: number;
  recentHardEfforts: number;
}

/** Finished numbers only. Names, IDs, devices, samples and birth year stay out. */
export function bandExplainPayload(
  sport: StravaSportType,
  training: TrainingState,
  ctx: TrainingContext,
  hrZones: HrZonesConfig,
  now = Date.now()
): BandExplainPayload {
  const band = training.bands[sport];
  const { workouts, hard } = recentCounts(training, sport, ctx, now);
  const paceStatus = !band ? 'starting' : !hard ? 'out_of_date' : band.confident ? 'confident' : 'cautious';
  const maxHr =
    ctx.manualMaxHr != null || ctx.birthYear != null || training.bands.maxHr
      ? resolveMaxHr({ maxHr: ctx.manualMaxHr }, ctx.birthYear, training.bands.maxHr)
      : null;
  const maxHeartRateSource =
    ctx.manualMaxHr != null ? 'user' : training.bands.maxHr ? 'measured' : ctx.birthYear != null ? 'age' : null;
  const zones =
    maxHr != null
      ? hrZoneRanges(hrZones, maxHr).map((range) => ({
          zone: range.zone,
          name: HR_ZONE_NAMES[range.zone],
          lowBpm: range.lo,
          highBpm: range.hi,
        }))
      : [];
  return {
    sport,
    paceStatus,
    thresholdPaceSecondsPer500m: band?.value ?? null,
    paceBands: band
      ? paceBands(band.value).map(({ name, fast, slow }) => ({
          name,
          fastSecondsPer500m: fast,
          slowSecondsPer500m: slow,
        }))
      : [],
    maxHeartRateBpm: maxHr,
    maxHeartRateSource,
    ageRange: ageRangeOf(ctx.birthYear),
    heartRateZones: zones,
    recentWorkouts: workouts,
    recentHardEfforts: hard,
  };
}
