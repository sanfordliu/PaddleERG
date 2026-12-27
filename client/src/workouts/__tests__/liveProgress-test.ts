import { meters, paddle, rest, seconds, workout } from '@/src/workouts/core/__tests__/fixtures';
import { startRun, stepProgress } from '@/src/workouts/core/engine';
import { livePace, liveStep, paceBar, stepBar } from '@/src/workouts/liveProgress';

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
      detail: '1:16 left of 2:00',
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
    expect(liveStep(run)?.bar).toMatchObject({ tile: 'elapsed', label: 'Rest progress' });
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
});
