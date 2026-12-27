import type { LiveMetrics } from '@/src/ble/types';
import type { MetricId } from '@/src/metrics/catalog';
import {
  expandWorkout,
  type PlannedStep,
  type StepTarget,
  type StructuredWorkout,
  type WorkoutStep,
} from './core/format';
import { runSteps, type IntervalRun } from './core/engine';
import { liveTargetValue } from './targetStatus';

function unique(ids: MetricId[]): MetricId[] {
  return [...new Set(ids)];
}

/** Tiles the current step is using: the metric that ends it, and its target. */
export function stepMetricIds(step: Pick<WorkoutStep, 'end' | 'target'>): MetricId[] {
  const ids: MetricId[] = [];
  switch (step.end.type) {
    case 'time':
    case 'manual':
      ids.push('elapsed');
      break;
    case 'distance':
      ids.push('distance');
      break;
    case 'strokes':
      ids.push('strokes');
      break;
  }
  if (step.target?.type === 'pace') ids.push('pace', 'avgPace');
  if (step.target?.type === 'power') ids.push('power', 'avgPower');
  if (step.target?.type === 'strokeRate') ids.push('spm');
  return unique(ids);
}

/** True when this tile is the live or average reading for the step target. */
export function stepTargetApplies(id: MetricId, target: StepTarget | null | undefined): boolean {
  if (!target) return false;
  if (target.type === 'pace') return id === 'pace' || id === 'avgPace';
  if (target.type === 'power') return id === 'power' || id === 'avgPower';
  return id === 'spm';
}

/** Live value used to judge a tile against the current step target. */
export function stepTargetValue(
  id: MetricId,
  target: StepTarget,
  metrics: LiveMetrics
): number | undefined {
  if (id === 'avgPace') {
    const value = metrics.averagePaceSecondsPer500m;
    return value != null && value > 0 ? value : undefined;
  }
  if (id === 'avgPower') {
    const value = metrics.averagePowerWatts;
    return value != null && value > 0 ? value : undefined;
  }
  return liveTargetValue(target, metrics);
}

/** The step whose tiles should be highlighted, including the first step during lead-in. */
export function currentCoachedStep(
  leadIn: { workout: StructuredWorkout } | null,
  run: IntervalRun | null
): PlannedStep | WorkoutStep | null {
  if (leadIn) return expandWorkout(leadIn.workout)[0] ?? null;
  if (!run || run.done) return null;
  return runSteps(run)[run.index] ?? null;
}
