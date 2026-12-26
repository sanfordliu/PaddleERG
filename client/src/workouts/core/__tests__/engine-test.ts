import {
  advanceRun,
  countdownNumber,
  endStep,
  runResults,
  secondsToStepEnd,
  startRun,
  stepProgress,
  type SessionTotals,
} from '../engine';
import { manual, meters, paddle, rest, seconds, strokes, workout } from './fixtures';

const at = (elapsed: number, distanceMeters = 0, strokeCount = 0): SessionTotals => ({
  elapsedMs: elapsed * 1000,
  distanceMeters,
  strokeCount,
});

describe('advanceRun', () => {
  test('ends a timed step exactly on time and splits the metres around it', () => {
    let run = startRun(
      workout([{ repeat: 2, steps: [paddle(seconds(10)), rest(seconds(5))] }]),
      at(0)
    );
    run = advanceRun(run, at(9, 27));
    run = advanceRun(run, at(11, 33));
    expect(run.index).toBe(1);
    expect(run.results[0]).toMatchObject({
      outcome: 'completed',
      kind: 'paddle',
      round: 1,
      seconds: 10,
      meters: 30,
    });
    expect(stepProgress(run)).toMatchObject({ seconds: 1, meters: 3, remaining: 4 });
  });

  test('a distance step is exactly its length and overshoot goes to the next step', () => {
    let run = startRun(workout([{ repeat: 2, steps: [paddle(meters(500)), rest(seconds(90))] }]), at(0));
    run = advanceRun(run, at(149, 498, 200));
    run = advanceRun(run, at(151, 503, 202));
    expect(run.results[0]).toMatchObject({ meters: 500, seconds: 149.8 });
    expect(run.results[0].averagePaceSecondsPer500m).toBeCloseTo(149.8);
    expect(stepProgress(run)?.meters).toBe(3);
    const total = run.results[0].meters + stepProgress(run)!.meters;
    expect(total).toBe(503);
  });

  test('stroke steps end on their count', () => {
    let run = startRun(workout([{ repeat: 1, steps: [paddle(strokes(20)), paddle(manual)] }]), at(0));
    run = advanceRun(run, at(10, 30, 19));
    expect(run.index).toBe(0);
    run = advanceRun(run, at(11, 33, 20));
    expect(run.index).toBe(1);
    expect(run.results[0].strokes).toBe(20);
  });

  test('crosses several steps in one update', () => {
    const run = advanceRun(
      startRun(workout([{ repeat: 3, steps: [paddle(seconds(10)), rest(seconds(5))] }]), at(0)),
      at(32, 64)
    );
    expect(run.index).toBe(4);
    expect(run.results.map((r) => r.seconds)).toEqual([10, 5, 10, 5]);
    expect(run.results.reduce((n, r) => n + r.meters, 0)).toBe(60);
  });

  test('finishes after the last paddle step, without its rest', () => {
    const run = advanceRun(
      startRun(workout([{ repeat: 2, steps: [paddle(seconds(10)), rest(seconds(5))] }]), at(0)),
      at(26)
    );
    expect(run.done).toBe(true);
    expect(run.results.map((r) => r.kind)).toEqual(['paddle', 'rest', 'paddle']);
    expect(run.last.elapsedMs).toBe(25_000);
    expect(advanceRun(run, at(60))).toBe(run);
    expect(stepProgress(run)).toBeNull();
  });

  test('runs the last rest when the workout keeps it', () => {
    const w = workout([{ repeat: 1, steps: [paddle(seconds(10)), rest(seconds(5))] }], false);
    const run = advanceRun(startRun(w, at(0)), at(12));
    expect(run.done).toBe(false);
    expect(advanceRun(run, at(15)).done).toBe(true);
  });

  test('never moves back when totals do', () => {
    let run = advanceRun(startRun(workout([{ repeat: 1, steps: [paddle(meters(100))] }]), at(0)), at(10, 30));
    run = advanceRun(run, at(9, 20));
    expect(run.last).toEqual(at(10, 30));
  });

  test('averages heart rate by time and starts again each step', () => {
    let run = startRun(workout([{ repeat: 1, steps: [paddle(seconds(10)), paddle(seconds(10))] }]), at(0));
    run = advanceRun(run, at(2), 100);
    run = advanceRun(run, at(10), 150);
    run = advanceRun(run, at(20));
    expect(run.results[0]).toMatchObject({ averageHeartRateBpm: 140, maxHeartRateBpm: 150 });
    expect(run.results[1]).toMatchObject({ averageHeartRateBpm: null, maxHeartRateBpm: null });
  });

  test('leaves impossible heart rates out of a step', () => {
    let run = startRun(workout([{ repeat: 1, steps: [paddle(seconds(10))] }]), at(0));
    for (const [second, bpm] of [[4, 150], [6, 255], [8, 0], [10, 150]]) run = advanceRun(run, at(second), bpm);
    expect(run.results[0]).toMatchObject({ averageHeartRateBpm: 150, maxHeartRateBpm: 150 });
  });
});

describe('endStep', () => {
  const w = workout([{ repeat: 2, steps: [paddle(manual), rest(seconds(60))] }]);

  test('manual steps complete, other steps are skipped', () => {
    let run = advanceRun(startRun(w, at(0)), at(600, 1500));
    expect(run.index).toBe(0);
    run = endStep(run, 0);
    run = endStep(advanceRun(run, at(620, 1510)), 1);
    expect(run.results.map((r) => [r.outcome, r.seconds, r.meters])).toEqual([
      ['completed', 600, 1500],
      ['skipped', 20, 10],
    ]);
  });

  test('ignores a tap meant for a step that already ended', () => {
    const run = endStep(startRun(w, at(0)), 0);
    expect(endStep(run, 0)).toBe(run);
  });
});

test('runResults includes the step the session stopped in', () => {
  const run = advanceRun(
    startRun(workout([{ repeat: 2, steps: [paddle(seconds(10)), rest(seconds(5))] }]), at(0)),
    at(12, 24)
  );
  expect(runResults(run).map((r) => r.outcome)).toEqual(['completed', 'stopped']);
  expect(runResults(run)[1]).toMatchObject({ kind: 'rest', seconds: 2, meters: 4 });
});

test('a run survives being saved and loaded', () => {
  const run = advanceRun(startRun(workout([{ repeat: 1, steps: [paddle(meters(100))] }]), at(0)), at(5, 40));
  const loaded = JSON.parse(JSON.stringify(run));
  expect(advanceRun(loaded, at(20, 100)).done).toBe(true);
});

describe('countdown', () => {
  test('estimates time left from live pace or stroke rate, then the step average', () => {
    const run = advanceRun(
      startRun(workout([{ repeat: 1, steps: [paddle(meters(500))] }]), at(0)),
      at(120, 400)
    );
    const progress = stepProgress(run)!;
    expect(secondsToStepEnd(progress, { paceSecondsPer500m: 100 })).toBe(20);
    expect(secondsToStepEnd(progress, {})).toBe(30);

    const byStroke = stepProgress(
      advanceRun(startRun(workout([{ repeat: 1, steps: [paddle(strokes(30))] }]), at(0)), at(20, 0, 20))
    )!;
    expect(secondsToStepEnd(byStroke, { strokeRateSpm: 30 })).toBe(20);
    expect(secondsToStepEnd(byStroke, {})).toBe(10);
  });

  test('has no estimate for manual steps or before any movement', () => {
    const open = stepProgress(startRun(workout([{ repeat: 1, steps: [paddle(manual)] }]), at(0)))!;
    expect(secondsToStepEnd(open, { paceSecondsPer500m: 100 })).toBeNull();
    const still = stepProgress(startRun(workout([{ repeat: 1, steps: [paddle(meters(9))] }]), at(0)))!;
    expect(secondsToStepEnd(still, {})).toBeNull();
  });

  test('counts 3, 2, 1 and never back up', () => {
    expect(countdownNumber(3.2, null)).toBeNull();
    expect(countdownNumber(3, null)).toBe(3);
    expect(countdownNumber(1.4, 3)).toBe(2);
    expect(countdownNumber(5, 2)).toBe(2);
    expect(countdownNumber(-0.5, 2)).toBe(1);
    expect(countdownNumber(null, null)).toBeNull();
  });
});
