import type { AccountSummary, AccountWorkout } from '@/src/account/types';
import { formatDuration, formatPace } from '@/src/metrics/catalog';
import { effortLabel } from '@/src/store/workoutRecord';
import { STRAVA_SPORT_OPTIONS } from '@/src/strava/config';
import type { StepOutcome, StepResult } from '@/src/workouts/core/engine';
import type { StructuredWorkout } from '@/src/workouts/core/format';
import { endLabel, formatMeters, targetLabel } from '@/src/workouts/core/labels';

export const NONE = '—';

export function sportLabel(sport: string | null): string {
  return STRAVA_SPORT_OPTIONS.find((o) => o.value === sport)?.label ?? 'Paddle';
}

export function dateLabel(time: number, now = Date.now()): string {
  // Some workouts from the first app versions have no start time.
  if (time <= 0) return 'Date unknown';
  const date = new Date(time);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(!sameYear && { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
}

export const paceLabel = (seconds: number | null) => formatPace(seconds ?? undefined);

const rounded = (value: number | null, unit: string) =>
  value == null ? NONE : `${Math.round(value)} ${unit}`;

/** Marks a total that can be too high. The detail screen explains it. */
const total = ({ totalsFrom }: AccountSummary, label: string) =>
  totalsFrom === 'unverified' && label !== NONE ? `About ${label}` : label;

export function effortText(rating: number | null): string {
  if (rating == null) return NONE;
  return effortLabel(rating) ?? `${rating} of 10`;
}

export function mainFigures({ summary, effortRating }: Pick<AccountWorkout, 'summary' | 'effortRating'>) {
  return {
    time: formatDuration(summary.activeSeconds),
    distance:
      summary.distanceMeters == null ? NONE : total(summary, formatMeters(summary.distanceMeters)),
    pace: total(summary, paceLabel(summary.averagePaceSecondsPer500m)),
    heartRate: rounded(summary.averageHeartRateBpm, 'bpm'),
    effort: effortText(effortRating),
  };
}

/** Everything else that was measured. Leaves out what was not. */
export function moreFigures(summary: AccountSummary): { label: string; value: string }[] {
  return [
    { label: 'Best minute pace', value: paceLabel(summary.bestPaceSecondsPer500m) },
    { label: 'Max heart rate', value: rounded(summary.maxHeartRateBpm, 'bpm') },
    { label: 'Avg power', value: rounded(summary.averagePowerWatts, 'W') },
    { label: 'Max power', value: rounded(summary.bestPowerWatts, 'W') },
    { label: 'Avg stroke rate', value: rounded(summary.averageStrokeRateSpm, 'SPM') },
    {
      label: 'Strokes',
      value: summary.strokeCount == null ? NONE : String(Math.round(summary.strokeCount)),
    },
    { label: 'Energy', value: rounded(summary.energyKcal, 'kcal') },
    { label: 'Resistance', value: summary.resistanceLevel == null ? NONE : String(summary.resistanceLevel) },
  ].filter((f) => f.value !== NONE);
}

const OUTCOMES: Record<StepOutcome, string> = {
  completed: 'Done',
  skipped: 'Skipped',
  stopped: 'Stopped here',
};

export interface StepRow {
  key: number;
  /** Such as "Paddle 500 m" and "Rest 1:30". */
  step: string;
  rest: boolean;
  round: string | null;
  target: string | null;
  time: string;
  distance: string;
  pace: string;
  heartRate: string;
  outcome: string;
}

export function stepRow(workout: StructuredWorkout, result: StepResult): StepRow {
  const block = workout.blocks[result.blockIndex];
  const planned = block?.steps[result.stepIndex];
  const rest = result.kind === 'rest';
  const name = rest ? 'Rest' : 'Paddle';
  return {
    key: result.index,
    step: planned ? `${name} ${planned.end.type === 'manual' ? 'open' : endLabel(planned.end)}` : name,
    rest,
    round: block && block.repeat > 1 ? `${result.round} of ${block.repeat}` : null,
    target: planned?.target ? targetLabel(planned.target) : null,
    time: formatDuration(Math.round(result.seconds)),
    distance: formatMeters(result.meters),
    pace: paceLabel(result.averagePaceSecondsPer500m),
    heartRate: rounded(result.averageHeartRateBpm, 'bpm'),
    outcome: OUTCOMES[result.outcome],
  };
}
