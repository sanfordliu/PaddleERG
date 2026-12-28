import { coachedEffort } from '@paddleerg/shared';
import type { LiveMetrics } from '@/src/ble/types';
import { formatDuration, formatPace } from '@/src/metrics/catalog';
import { runSteps, stepProgress, type IntervalRun, type StepProgress } from './core/engine';
import type { PlannedStep, StepTarget } from './core/format';
import { endLabel, formatClock } from './core/labels';
import { targetStatus } from './targetStatus';

/** Pace seconds on each side of the target that still count as on target. */
const PACE_BAND_SECONDS = 3;
/** How far past the band the pace bar still shows a marker. */
const PACE_BAR_PAD_SECONDS = 20;

export type PaceSide = 'ahead' | 'in' | 'behind';

export interface StepBar {
  tile: 'elapsed' | 'distance' | 'strokes';
  label: string;
  detail: string;
  fraction: number;
}

export interface PaceBar {
  targetLabel: string;
  rangeLeft: number;
  rangeWidth: number;
  mark: number | null;
  side: PaceSide | null;
  status: string;
}

export function stepLine(steps: PlannedStep[], index: number): string {
  const step = steps[index];
  if (!step) return '';
  if (step.kind === 'rest') {
    const paddles = steps.slice(0, index).filter((s) => s.kind === 'paddle').length;
    return paddles > 0 ? `Rest after paddle ${paddles}` : 'Rest';
  }
  const paddles = steps.filter((s) => s.kind === 'paddle').length;
  const position = steps.slice(0, index + 1).filter((s) => s.kind === 'paddle').length;
  const length = step.end.type === 'manual' ? '' : ` · ${endLabel(step.end)}`;
  const title = paddles === 1 ? 'Paddle' : `Paddle ${position} of ${paddles}`;
  return `${title}${length}`;
}

export function stepBar(progress: StepProgress): StepBar | null {
  const { step, remaining, fraction, done, goal } = progress;
  if (goal == null || remaining == null) return null;
  const rest = step.kind === 'rest';
  if (step.end.type === 'time') {
    return {
      tile: 'elapsed',
      label: rest ? 'Rest progress' : 'Step progress',
      detail: `${formatClock(remaining)} left of ${formatClock(goal)}`,
      fraction,
    };
  }
  if (step.end.type === 'distance') {
    return {
      tile: 'distance',
      label: 'Step progress',
      detail: `${Math.floor(done)} m of ${Math.round(goal)} m`,
      fraction,
    };
  }
  return {
    tile: 'strokes',
    label: 'Step progress',
    detail: `${Math.floor(done)} of ${Math.round(goal)} strokes`,
    fraction,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Slower paces sit on the left, faster paces on the right. */
function pacePosition(seconds: number, slow: number, fast: number): number {
  return clamp(((slow - seconds) / (slow - fast)) * 100, 2, 98);
}

export function paceBar(
  target: StepTarget,
  metrics: LiveMetrics,
  personalized?: { lo: number; hi: number; easy: boolean }
): PaceBar | null {
  if (target.type !== 'pace') return null;
  const goal = target.secondsPer500m;
  const slowEdge = personalized ? personalized.hi : goal + PACE_BAND_SECONDS;
  const fastEdge = personalized ? personalized.lo : goal - PACE_BAND_SECONDS;
  const slow = slowEdge + PACE_BAR_PAD_SECONDS;
  const fast = fastEdge - PACE_BAR_PAD_SECONDS;
  const rangeLeft = pacePosition(slowEdge, slow, fast);
  const rangeRight = pacePosition(fastEdge, slow, fast);
  const value = metrics.instantaneousPaceSecondsPer500m;
  const live = value != null && value > 0 ? value : null;
  let side: PaceSide | null = null;
  let status = `Target ${formatPace(fastEdge)}–${formatPace(slowEdge)}`;
  if (live != null && personalized) {
    if (live < fastEdge) {
      side = 'ahead';
      status = personalized.easy ? 'Ease off to stay easy' : 'Ahead of target';
    } else if (live > slowEdge && !personalized.easy) {
      side = 'behind';
      status = 'Behind target';
    } else {
      side = 'in';
      status = 'On target';
    }
  } else if (live != null) {
    const judged = targetStatus(target, live);
    if (judged.side === 'in') {
      side = 'in';
      status = 'On target';
    } else if (live < goal) {
      side = 'ahead';
      status = 'Ahead of target';
    } else {
      side = 'behind';
      status = 'Behind target';
    }
  }
  return {
    targetLabel: `Target ${formatClock(fastEdge)}–${formatClock(slowEdge)}`,
    rangeLeft,
    rangeWidth: Math.max(8, rangeRight - rangeLeft),
    mark: live == null ? null : pacePosition(live, slow, fast),
    side,
    status,
  };
}

export function liveStep(run: IntervalRun | null): {
  progress: StepProgress;
  line: string;
  bar: StepBar | null;
  rest: boolean;
} | null {
  if (!run || run.done) return null;
  const progress = stepProgress(run);
  if (!progress) return null;
  return {
    progress,
    line: stepLine(runSteps(run), run.index),
    bar: stepBar(progress),
    rest: progress.step.kind === 'rest',
  };
}

export function livePace(run: IntervalRun | null, metrics: LiveMetrics): PaceBar | null {
  if (!run || run.done) return null;
  const step = runSteps(run)[run.index];
  if (!step || step.kind !== 'paddle' || step.target?.type !== 'pace') return null;
  const coaching = run.workout.coaching;
  if (coaching) {
    const effort = coachedEffort(run.workout, step.blockIndex, step.stepIndex);
    const target = effort && effort !== 'rest' ? coaching.targets?.[effort] : undefined;
    if (target)
      return paceBar(step.target, metrics, {
        ...target.pace,
        easy: effort === 'easy',
      });
  }
  return paceBar(step.target, metrics);
}

export function structuredTileValue(
  tile: 'elapsed' | 'distance',
  progress: StepProgress
): string {
  if (tile === 'elapsed') return formatDuration(progress.seconds);
  return String(Math.round(progress.meters));
}
