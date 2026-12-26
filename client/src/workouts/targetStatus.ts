import type { LiveMetrics } from '@/src/ble/types';
import type { StepTarget } from './core/format';

export interface TargetStatus {
  side: 'under' | 'in' | 'over';
  /** Well outside the target, shown in a stronger colour. */
  far: boolean;
  text: string;
}

/** Live value for a target, or undefined while the erg is not reporting one. */
export function liveTargetValue(target: StepTarget, metrics: LiveMetrics): number | undefined {
  const value = {
    pace: metrics.instantaneousPaceSecondsPer500m,
    power: metrics.instantaneousPowerWatts,
    strokeRate: metrics.strokeRateSpm,
  }[target.type];
  return value != null && value > 0 ? value : undefined;
}

/** Within `inside` counts as on target; beyond `far` counts as well off. */
function tolerance(target: StepTarget): { inside: number; far: number } {
  switch (target.type) {
    case 'pace':
      return { inside: 3, far: 10 };
    case 'power':
      return { inside: Math.max(5, target.watts * 0.05), far: Math.max(15, target.watts * 0.15) };
    case 'strokeRate':
      return { inside: 2, far: 6 };
  }
}

export function targetStatus(target: StepTarget, value: number): TargetStatus {
  const goal =
    target.type === 'pace'
      ? target.secondsPer500m
      : target.type === 'power'
        ? target.watts
        : target.spm;
  const diff = Math.round(value) - goal;
  const size = Math.abs(diff);
  const { inside, far } = tolerance(target);
  if (size <= inside) return { side: 'in', far: false, text: 'On target' };

  // A higher pace number is slower, so it is under the target effort.
  const under = target.type === 'pace' ? diff > 0 : diff < 0;
  const text =
    target.type === 'pace'
      ? `${size} s ${under ? 'slow' : 'fast'}`
      : `${size}${target.type === 'power' ? ' W' : ''} ${under ? 'low' : 'high'}`;
  return { side: under ? 'under' : 'over', far: size > far, text };
}
