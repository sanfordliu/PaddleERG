import {
  BASELINE_DAY_MS,
  baselineTargets,
  TRAINING_EFFORTS,
  type Baseline,
  type BaselineSport,
  type TrainingFeedback,
  type TrainingSegment,
} from './baseline';
import type { TrainingEffort } from './format';

export interface BaselineTraining {
  workoutId: string;
  name: string;
  sport: BaselineSport;
  startedAt: number;
  endedAt: number;
  timeZone: string | null;
  ergometer: string | null;
  resistanceLevel: number | null;
  segments: TrainingSegment[];
  feedback: TrainingFeedback | null;
  feedbackDone?: boolean;
  excluded?: boolean;
  /** Best 10-minute speed, used to confirm a provisional estimate. */
  longSpeed?: number | null;
  peakHeartRateBpm?: number | null;
}

export interface BaselineAdjustment {
  baseline: Baseline;
  reason: string;
  confirm: boolean;
}

const WEEK = 7 * BASELINE_DAY_MS;

export function trainingDay(time: number, timeZone: string | null): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone ?? 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(time));
  } catch {
    return new Date(time).toISOString().slice(0, 10);
  }
}

export function comparableTraining(baseline: Baseline, workout: BaselineTraining): boolean {
  if (workout.sport !== baseline.sport || workout.excluded || workout.feedback === 'tired')
    return false;
  if (workout.startedAt < baseline.testedAt) return false;
  if (baseline.ergometer && workout.ergometer && baseline.ergometer !== workout.ergometer)
    return false;
  if (
    baseline.resistanceLevel != null &&
    workout.resistanceLevel != null &&
    Math.abs(baseline.resistanceLevel - workout.resistanceLevel) > 0.5
  ) {
    return false;
  }
  return true;
}

/** The hardest effort that made up a meaningful part of the workout. */
export function mainTrainingSegment(workout: BaselineTraining): TrainingSegment | null {
  const segments = workout.segments.filter((s) => s.speed != null && s.speed > 0);
  if (!segments.length) return null;
  const meaningful = segments.filter((s) => s.seconds >= 120);
  const list = meaningful.length ? meaningful : segments;
  return list.reduce((main, s) =>
    TRAINING_EFFORTS.indexOf(s.effort) > TRAINING_EFFORTS.indexOf(main.effort) ? s : main
  );
}

function latestDays(workouts: readonly BaselineTraining[], count: number): BaselineTraining[] {
  const days = new Map<string, BaselineTraining>();
  for (const w of [...workouts].sort((a, b) => a.endedAt - b.endedAt)) {
    days.set(trainingDay(w.startedAt, w.timeZone), w);
  }
  return [...days.values()].slice(-count);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Reviews training since the current baseline. At most one adjustment is made per week. */
export function reviewBaselineTraining(
  baseline: Baseline,
  workouts: readonly BaselineTraining[],
  now: number
): BaselineAdjustment | null {
  const last = Math.max(baseline.testedAt, baseline.lastAdjustedAt ?? 0);
  const comparable = workouts
    .filter((w) => comparableTraining(baseline, w) && w.endedAt > baseline.evidenceAt)
    .sort((a, b) => a.endedAt - b.endedAt);
  if (!comparable.length) return null;

  const change = (factor: number, reason: string, confirm = false): BaselineAdjustment => ({
    baseline: {
      ...baseline,
      thresholdSpeed: baseline.thresholdSpeed * factor,
      evidenceAt: comparable[comparable.length - 1].endedAt,
      lastAdjustedAt: now,
    },
    reason,
    confirm,
  });

  if (baseline.lastAdjustedAt != null && now - baseline.lastAdjustedAt < WEEK) return null;

  // During the first week, repeated reports that Easy is too hard lower the estimate sooner.
  if (now - baseline.testedAt < WEEK) {
    const easyHard = latestDays(
      comparable.filter(
        (w) => w.feedback === 'harder' && mainTrainingSegment(w)?.effort === 'easy'
      ),
      2
    );
    if (easyHard.length === 2) {
      return change(0.97, 'Easy workouts felt too hard twice, so your targets are 3% easier.');
    }
    return null;
  }
  if (now - last < WEEK) return null;

  const latest = comparable[comparable.length - 1];
  const latestMain = mainTrainingSegment(latest);
  const recent = latestDays(comparable, 3);

  if (recent.length === 3) {
    const poor = recent.every((w) => {
      if (w.feedback === 'harder') return true;
      const main = mainTrainingSegment(w);
      if (!main || main.effort === 'easy' || main.targetPace == null || main.speed == null)
        return false;
      return main.speed <= (500 / main.targetPace) * 0.98;
    });
    if (poor) {
      const explained = recent.some((w) => w.feedback === 'harder');
      const oneWeek = recent[2].startedAt - recent[0].startedAt < WEEK;
      return change(
        0.97,
        explained
          ? 'Your last three workouts on separate days felt too hard or were slower than planned. Your targets are 3% easier.'
          : 'Your last three workouts on separate days were slower than planned. Lower your targets by 3%?',
        !explained && oneWeek
      );
    }
  }

  if (latestMain) {
    // Compare the same prescribed effort and similar durations.
    for (const effort of TRAINING_EFFORTS) {
      const matching = comparable.filter((w) => {
        const main = mainTrainingSegment(w);
        return main?.effort === effort;
      });
      if (matching.length < 3) continue;
      const reference = mainTrainingSegment(matching[matching.length - 1])!;
      const similar = matching.filter((w) => {
        const s = mainTrainingSegment(w)!;
        return s.seconds >= reference.seconds / 2 && s.seconds <= reference.seconds * 2;
      });
      const days = latestDays(similar, 3);
      if (days.length < 3) continue;

      if (effort === 'steady' || effort === 'threshold') {
        const first = similar.find((w) => mainTrainingSegment(w)?.heartRateBpm != null);
        const improved = days.every((w) => {
          const s = mainTrainingSegment(w)!;
          if (!s.completed || s.paused || s.speed == null || s.targetPace == null) return false;
          if (s.speed < (500 / s.targetPace) * 0.995) return false;
          if (w.feedback === 'easier') return true;
          if (w.feedback === 'harder' || !first || first.workoutId === w.workoutId) return false;
          const before = mainTrainingSegment(first)!;
          return (
            before.heartRateBpm != null &&
            s.heartRateBpm != null &&
            before.speed != null &&
            Math.abs(s.speed - before.speed) / before.speed <= 0.03 &&
            before.heartRateBpm - s.heartRateBpm >= 5
          );
        });
        if (improved) {
          return change(
            1.02,
            'Three workouts on separate days met your targets with less effort. Your pace and power targets are 2% higher.'
          );
        }
      }
    }

    for (const effort of TRAINING_EFFORTS) {
      const target = baselineTargets(baseline, effort);
      if (!target?.spm) continue;
      const matching = comparable.filter((w) =>
        w.segments.some(
          (s) => s.effort === effort && s.spm != null && s.seconds >= 120 && s.completed
        )
      );
      const days = latestDays(matching, 3);
      if (days.length < 3) continue;
      const rates = days.map((w) => w.segments.find((s) => s.effort === effort)!.spm!);
      if (Math.max(...rates) - Math.min(...rates) > 6) continue;
      const current = (target.spm.lo + target.spm.hi) / 2;
      const difference = median(rates) - current;
      if (Math.abs(difference) < 2) continue;
      const delta = Math.sign(difference) * Math.min(3, Math.round(Math.abs(difference)));
      return {
        baseline: {
          ...baseline,
          spmAdjustments: {
            ...baseline.spmAdjustments,
            [effort]: (baseline.spmAdjustments[effort] ?? 0) + delta,
          },
          evidenceAt: latest.endedAt,
          lastAdjustedAt: now,
        },
        reason: `Your ${effort} stroke rate changed by ${delta > 0 ? '+' : ''}${delta} SPM to match your recent workouts.`,
        confirm: false,
      };
    }
  }
  return null;
}
