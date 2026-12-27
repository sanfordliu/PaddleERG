import { meters, paddle, rest, seconds, strokes, workout } from '@/src/workouts/core/__tests__/fixtures';
import { startRun } from '@/src/workouts/core/engine';
import {
  currentCoachedStep,
  stepMetricIds,
  stepTargetApplies,
  stepTargetValue,
} from '@/src/workouts/stepTiles';

describe('stepMetricIds', () => {
  test('highlights the metric a distance step is tracking and its pace target', () => {
    expect(
      stepMetricIds(paddle(meters(500), { type: 'pace', secondsPer500m: 150 }))
    ).toEqual(['distance', 'pace', 'avgPace']);
  });

  test('highlights time for a timed paddle and power or stroke-rate targets', () => {
    expect(stepMetricIds(paddle(seconds(120), { type: 'power', watts: 180 }))).toEqual([
      'elapsed',
      'power',
      'avgPower',
    ]);
    expect(stepMetricIds(paddle(strokes(40), { type: 'strokeRate', spm: 28 }))).toEqual([
      'strokes',
      'spm',
    ]);
  });

  test('highlights time for rest and for a manual step', () => {
    expect(stepMetricIds(rest(seconds(90)))).toEqual(['elapsed']);
    expect(stepMetricIds(paddle({ type: 'manual' }))).toEqual(['elapsed']);
  });
});

describe('currentCoachedStep', () => {
  const plan = workout([{ repeat: 2, steps: [paddle(meters(500)), rest(seconds(90))] }]);

  test('uses the first step during lead-in', () => {
    expect(currentCoachedStep({ workout: plan }, null)?.end).toEqual(meters(500));
  });

  test('uses the active step of a run', () => {
    const run = startRun(plan, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 });
    expect(currentCoachedStep(null, { ...run, index: 1 })?.kind).toBe('rest');
    expect(currentCoachedStep(null, { ...run, done: true })).toBeNull();
  });
});

describe('step target tiles', () => {
  test('apply a pace target to pace tiles and read the matching value', () => {
    const target = { type: 'pace' as const, secondsPer500m: 150 };
    expect(stepTargetApplies('pace', target)).toBe(true);
    expect(stepTargetApplies('avgPace', target)).toBe(true);
    expect(stepTargetApplies('distance', target)).toBe(false);
    expect(
      stepTargetValue('pace', target, { instantaneousPaceSecondsPer500m: 148 })
    ).toBe(148);
    expect(stepTargetValue('avgPace', target, { averagePaceSecondsPer500m: 152 })).toBe(152);
  });
});
