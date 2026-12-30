import {
  manual,
  meters,
  paddle,
  rest,
  seconds,
  strokes,
  workout,
} from '@/src/workouts/core/__tests__/fixtures';
import { startRun, stepProgress } from '@/src/workouts/core/engine';
import {
  livePace,
  liveStep,
  paceBar,
  stepBar,
  stepLine,
  structuredTileValue,
} from '@/src/workouts/liveProgress';

const plan = workout([
  {
    repeat: 2,
    steps: [paddle(seconds(120), { type: 'pace', secondsPer500m: 135 }), rest(seconds(60))],
  },
]);

const distancePlan = workout([
  { repeat: 1, steps: [paddle(meters(500), { type: 'pace', secondsPer500m: 135 })] },
]);

function runAt(
  base: ReturnType<typeof startRun>,
  elapsedMs: number,
  distanceMeters: number,
  index = 0
) {
  return {
    ...base,
    index,
    last: { elapsedMs, distanceMeters, strokeCount: 0 },
    stepStart:
      index === 0
        ? { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 }
        : { elapsedMs: 120_000, distanceMeters: 200, strokeCount: 0 },
  };
}

describe('live step progress', () => {
  test('names the paddle and puts a time step on the Time tile', () => {
    const run = runAt(startRun(plan, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 }), 44_000, 98);
    expect(liveStep(run)?.line).toBe('Paddle 1 of 2 · 2:00');
    expect(stepBar(stepProgress(run)!)).toMatchObject({
      tile: 'elapsed',
      detail: '1:16 left',
    });
  });

  test('names rest and leaves pace without a target', () => {
    const run = runAt(
      startRun(plan, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 }),
      158_000,
      242,
      1
    );
    expect(liveStep(run)).toMatchObject({ line: 'Rest after paddle 1', rest: true });
    expect(liveStep(run)?.bar).toMatchObject({
      tile: 'elapsed',
      label: 'Rest progress',
      detail: '0:22 left',
    });
    expect(livePace(run, { instantaneousPaceSecondsPer500m: 220 })).toBeNull();
  });

  test('puts a distance step on the Distance tile', () => {
    const run = runAt(
      startRun(distancePlan, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 }),
      126_000,
      320
    );
    expect(liveStep(run)?.line).toBe('Paddle · 500 m');
    expect(stepBar(stepProgress(run)!)).toMatchObject({
      tile: 'distance',
      detail: '320 m of 500 m',
    });
  });
});

describe('paceBar', () => {
  const target = { type: 'pace' as const, secondsPer500m: 135 };

  test('marks a faster pace ahead of the target band', () => {
    const bar = paceBar(target, { instantaneousPaceSecondsPer500m: 124 });
    expect(bar?.status).toBe('Ahead of target');
    expect(bar!.mark!).toBeGreaterThan(bar!.rangeLeft + bar!.rangeWidth);
  });

  test('marks a pace inside the band as on target', () => {
    const bar = paceBar(target, { instantaneousPaceSecondsPer500m: 134 });
    expect(bar?.status).toBe('On target');
    expect(bar!.mark!).toBeGreaterThan(bar!.rangeLeft);
    expect(bar!.mark!).toBeLessThan(bar!.rangeLeft + bar!.rangeWidth);
  });

  test('marks a slower pace behind the target band', () => {
    const bar = paceBar(target, { instantaneousPaceSecondsPer500m: 152 });
    expect(bar?.status).toBe('Behind target');
    expect(bar!.mark!).toBeLessThan(bar!.rangeLeft);
  });

  test('gives free paddle no pace bar', () => {
    expect(livePace(null, { instantaneousPaceSecondsPer500m: 134 })).toBeNull();
  });

  test('uses personalized easy and hard bands', () => {
    expect(
      paceBar(target, { instantaneousPaceSecondsPer500m: 120 }, { lo: 130, hi: 140, easy: true })
        ?.status
    ).toBe('Ease off to stay easy');
    expect(
      paceBar(target, { instantaneousPaceSecondsPer500m: 150 }, { lo: 130, hi: 140, easy: false })
        ?.status
    ).toBe('Behind target');
    expect(
      paceBar(target, { instantaneousPaceSecondsPer500m: 135 }, { lo: 130, hi: 140, easy: false })
        ?.status
    ).toBe('On target');
    expect(paceBar({ type: 'power', watts: 180 }, { instantaneousPaceSecondsPer500m: 135 })).toBeNull();
    expect(paceBar(target, {})?.mark).toBeNull();
  });
});

describe('step lines and tiles', () => {
  test('names a lone paddle, a leading rest, and a manual step', () => {
    const alone = workout([{ repeat: 1, steps: [paddle(manual)] }]);
    const run = startRun(alone, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 });
    expect(stepLine([], 0)).toBe('');
    expect(liveStep(run)?.line).toBe('Paddle');
    expect(stepLine([{ kind: 'rest', end: seconds(30), target: null, blockIndex: 0, stepIndex: 0, round: 1 }], 0)).toBe(
      'Rest'
    );
    expect(liveStep(null)).toBeNull();
    expect(liveStep({ ...run, done: true })).toBeNull();
  });

  test('puts a stroke step on the strokes tile and formats tile values', () => {
    const plan = workout([{ repeat: 1, steps: [paddle(strokes(40))] }]);
    const run = {
      ...startRun(plan, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 }),
      last: { elapsedMs: 20_000, distanceMeters: 80, strokeCount: 12 },
    };
    const progress = stepProgress(run)!;
    expect(stepBar(progress)).toMatchObject({ tile: 'strokes', detail: '12 of 40 strokes' });
    expect(structuredTileValue('elapsed', progress)).toMatch(/:/);
    expect(structuredTileValue('distance', progress)).toBe('80');
    expect(stepBar({ ...progress, goal: null, remaining: null })).toBeNull();
  });
});
