import { dateLabel, effortText, mainFigures, moreFigures, stepRow } from '@/src/account/format';
import { sampleChunk, toUpload, uploadSamples } from '@/src/account/record';
import type { SavedWorkout } from '@/src/store/workoutRecord';
import { readSavedWorkout } from '@/src/store/workoutRecord';
import { advanceRun, endStep, runResults, startRun } from '@/src/workouts/core/engine';
import { samplesUpload, workoutUpload } from './serverSchema';

const START = Date.parse('2026-06-01T12:00:00Z');

function workout(change: Partial<SavedWorkout> = {}): SavedWorkout {
  return {
    id: 'workout-1',
    version: 2,
    startedAt: START,
    endedAt: START + 130_000,
    // The counters stand at 5,000 when the samples begin.
    metrics: {
      elapsedSeconds: 120,
      distanceMeters: 480,
      strokeCount: 60,
      totalEnergyKcal: 20,
      averagePaceSecondsPer500m: 125,
      resistanceLevel: 4,
    },
    samples: Array.from({ length: 121 }, (_, i) => ({
      t: START + i * 1000 + (i > 60 ? 10_000 : 0),
      metrics: {
        elapsedSeconds: i,
        distanceMeters: 5000 + i * 4 + (i > 60 ? 30 : 0),
        strokeCount: 900 + i / 2,
        totalEnergyKcal: 300 + i / 6,
        instantaneousPowerWatts: i % 2 ? 100 : 140,
        strokeRateSpm: 30,
        heartRateBpm: 140 + (i % 5),
      },
    })),
    pauses: [{ startedAt: START + 60_500, endedAt: START + 70_500 }],
    heartRateSource: 'strap',
    sportType: 'Rowing',
    effortRating: 7,
    ...change,
  };
}

const structured: SavedWorkout['structured'] = {
  workout: {
    version: 1,
    id: 'plan-1',
    name: 'Two pieces',
    skipLastRest: true,
    blocks: [
      {
        repeat: 2,
        steps: [
          { kind: 'paddle', end: { type: 'distance', meters: 200 }, target: { type: 'pace', secondsPer500m: 130 } },
          { kind: 'rest', end: { type: 'manual' }, target: null },
        ],
      },
    ],
  },
  steps: [
    {
      index: 0,
      blockIndex: 0,
      stepIndex: 0,
      round: 1,
      kind: 'paddle',
      outcome: 'completed',
      seconds: 50.4,
      meters: 200,
      strokes: 25,
      averagePaceSecondsPer500m: 126,
      averageHeartRateBpm: 141.6,
      maxHeartRateBpm: 144,
    },
    {
      index: 1,
      blockIndex: 0,
      stepIndex: 1,
      round: 1,
      kind: 'rest',
      outcome: 'stopped',
      seconds: 9,
      meters: 0,
      strokes: 0,
      averagePaceSecondsPer500m: null,
      averageHeartRateBpm: null,
      maxHeartRateBpm: null,
    },
  ],
};

describe('what is sent to the account', () => {
  test('the server accepts every kind of saved workout, with nothing dropped', () => {
    const context = {
      timeZone: 'America/Toronto',
      ergName: 'Whipr',
      bands: { version: 1 as const, maxHrBpm: 180 },
    };
    const oldest = readSavedWorkout({ metrics: {}, samples: [] }, 0);
    for (const w of [workout({ structured, context }), workout({ version: 1 }), oldest]) {
      const upload = toUpload(w);
      const parsed = workoutUpload.parse(JSON.parse(JSON.stringify(upload)));
      expect(Object.keys(parsed).sort()).toEqual(Object.keys(upload).sort());
      expect(parsed.detail.structured).toEqual(upload.detail.structured);
    }
    const chunk = sampleChunk(workout().samples, 0, 600);
    const uploadId = '7e58ff6b-1f7c-4f0e-8a65-7a1c4be0a3a5';
    expect(samplesUpload.parse({ uploadId, samples: chunk }).samples).toMatchObject({
      t: chunk.t,
    });
  });

  test('keeps session totals of new workouts and works out the rest from the samples', () => {
    const { summary, calculated } = toUpload(workout());
    expect(summary).toMatchObject({
      totalsFrom: 'session',
      distanceMeters: 480,
      averagePowerWatts: expect.closeTo(120, 0),
      bestPowerWatts: 140,
      averageHeartRateBpm: 142,
      maxHeartRateBpm: 144,
      heartRateGoodShare: 1,
      bestPaceSecondsPer500m: 125,
    });
    expect(calculated?.effort.id).toBe('workout-1');
    expect(calculated).toMatchObject({
      version: 2,
      sessionLoad: { method: 'effort', value: 14 },
    });
    expect(calculated && 'timeInBand' in calculated ? calculated.timeInBand : null).toBeTruthy();
  });

  test('a heart rate that stops changing is in the summary, as it is in the steps', () => {
    // Climbs to 172 and stays there, like the steps on the history screen.
    const samples = Array.from({ length: 341 }, (_, i) => ({
      t: START + i * 1000,
      metrics: { elapsedSeconds: i, distanceMeters: i * 4, heartRateBpm: Math.min(172, 140 + Math.floor(i / 5)) },
    }));
    let run = startRun(structured!.workout, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 });
    for (const { metrics } of samples) {
      const { elapsedSeconds, distanceMeters, heartRateBpm } = metrics;
      const at = { elapsedMs: elapsedSeconds * 1000, distanceMeters, strokeCount: 0 };
      run = advanceRun(run, at, heartRateBpm);
      if (elapsedSeconds === 170) run = endStep(run, 1);
    }
    const steps = runResults(run);
    const { summary, calculated } = toUpload(
      workout({ samples, pauses: [], structured: { workout: structured!.workout, steps } })
    );
    const averages = steps.map((s) => s.averageHeartRateBpm ?? 0);
    expect(Math.max(...averages)).toBe(172);
    expect(summary.maxHeartRateBpm).toBe(172);
    expect(summary.averageHeartRateBpm).toBe(164);
    // It can still be a frozen sensor, so it is marked and must not move the bands.
    expect(summary.heartRateGoodShare).toBeLessThan(0.8);
    expect(calculated?.effort.peakHr).toBeNull();
  });

  test('the max includes a peak that only a step recorded, but not a sensor fault', () => {
    const withPeak = (maxHeartRateBpm: number) => {
      const [first, ...rest] = structured!.steps;
      const steps = [{ ...first, maxHeartRateBpm }, ...rest];
      return toUpload(workout({ structured: { ...structured!, steps } })).summary.maxHeartRateBpm;
    };
    expect(withPeak(151)).toBe(151);
    expect(withPeak(255)).toBe(144);
  });

  test('recalculates version 1 totals without metres from before Start or a pause', () => {
    const { summary } = toUpload(
      workout({ version: 1, metrics: { elapsedSeconds: 120, distanceMeters: 12_815, strokeCount: 960 } })
    );
    expect(summary.totalsFrom).toBe('samples');
    // The readings next to a pause can hold metres from it, so two seconds are left out.
    expect(summary.distanceMeters).toBeCloseTo(472);
    expect(summary.strokeCount).toBeCloseTo(59);
    expect(summary.averagePaceSecondsPer500m).toBeCloseTo((120 / 472) * 500);
  });

  test('marks version 1 totals that the samples cannot confirm', () => {
    const { summary } = toUpload(workout({ version: 1, samples: [] }));
    expect(summary).toMatchObject({ totalsFrom: 'unverified', distanceMeters: 480 });
    expect(mainFigures({ summary, effortRating: null })).toMatchObject({
      distance: 'About 480 m',
      effort: '—',
    });
  });

  test('thins a recording that is over the limit instead of failing', () => {
    const samples = Array.from({ length: 90_000 }, (_, i) => ({ t: START + i, metrics: {} }));
    const sent = uploadSamples(workout({ samples }));
    expect(sent).toHaveLength(86_400);
    expect(sent[0].t).toBe(START);
  });
});

describe('labels', () => {
  test('step results show the plan next to what was done', () => {
    const { workout: plan, steps } = structured!;
    expect(stepRow(plan, steps[0])).toMatchObject({
      step: 'Paddle 200 m',
      round: '1 of 2',
      target: '2:10',
      time: '0:50',
      pace: '2:06',
      heartRate: '142 bpm',
      outcome: 'Done',
    });
    expect(stepRow(plan, steps[1])).toMatchObject({
      step: 'Rest open',
      target: null,
      pace: '—',
      outcome: 'Stopped here',
    });
  });

  test('leaves out what was not measured', () => {
    const { summary } = toUpload(workout({ samples: [], metrics: { elapsedSeconds: 5 } }));
    expect(moreFigures(summary)).toEqual([]);
    expect(dateLabel(0)).toBe('Date unknown');
    expect(dateLabel(START, START)).not.toContain('2026');
    expect(effortText(7)).toBe('Very hard');
    expect(effortText(4)).toBe('4 of 10');
  });
});
