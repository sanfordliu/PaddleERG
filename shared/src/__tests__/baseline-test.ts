import {
  allBaselineTargets,
  analyzeBaseline,
  analyzeTraining,
  heartRateGuidance,
  isBaselineSport,
  BASELINE_DAY_MS,
  BASELINE_STEPS,
  baselineFromResult,
  baselineInstruction,
  baselineTargets,
  baselineWorkout,
  isBaselineTest,
  nextRetestAt,
  type BaselineProtocol,
  type BaselineSource,
} from '../baseline';
import { reviewBaselineTraining, type BaselineTraining } from '../baselineAdjustments';
import { coachedEffort, parseWorkout, workoutTotals } from '../format';
import { checkLoadLimits } from '../loadLimits';

const START = Date.UTC(2026, 11, 1, 12);

function recording(protocol: BaselineProtocol = 'standard', total = 960): BaselineSource {
  const workout = baselineWorkout('baseline01', protocol, 'Kayaking', false, total);
  const protocolSteps = workout.blocks[0].steps.map((step) => ({
    seconds: step.end.type === 'time' ? step.end.seconds : 0,
    rest: step.kind === 'rest',
  }));
  const steps = protocolSteps.map((step) => ({
    outcome: 'completed' as const,
    seconds: step.seconds,
    meters: 0,
  }));
  const samples = [];
  let distance = 0;
  let index = 0;
  let boundary = protocolSteps[0].seconds;
  for (let t = 0; t <= total; t++) {
    while (index < steps.length - 1 && t >= boundary) {
      index++;
      boundary += steps[index].seconds;
    }
    const step = protocolSteps[index];
    const test = protocol === 'standard' && index === 3;
    const speed = step.rest
      ? 0
      : test
        ? 1000 / 240
        : protocol === 'beginner'
          ? 2 + index * 0.1
          : 2.5;
    samples.push({
      t: START + t * 1000,
      elapsedSeconds: t,
      distanceMeters: distance,
      strokeRateSpm: step.rest ? 0 : test ? 80 : 56,
      instantaneousPowerWatts: step.rest ? 0 : test ? 160 : 40,
      heartRateBpm: test ? 170 : 120,
      resistanceLevel: 5,
    });
    distance += speed;
  }
  return { workout, steps, startedAt: START, pauses: [], samples };
}

const meta = {
  workoutId: 'workout01',
  sport: 'Kayaking' as const,
  endedAt: START + 960_000,
  ergometer: 'Whipr',
  resistanceLevel: 5,
};

function baselineOf(source = recording()) {
  const result = analyzeBaseline(source, meta)!;
  const built = baselineFromResult(result);
  if (!built.ok) throw new Error(built.message);
  return built.baseline;
}

describe('baseline tests', () => {
  test.each(['standard', 'beginner'] as const)(
    '%s test lasts 16 minutes and has no targets',
    (protocol) => {
      const workout = baselineWorkout('baseline01', protocol, 'Kayaking');
      expect(workoutTotals(workout).seconds).toBe(960);
      expect(isBaselineTest(workout)).toBe(true);
      expect(parseWorkout(JSON.parse(JSON.stringify(workout)))).toEqual({
        ok: true,
        workout,
      });
      expect(workout.blocks[0].steps.every((step) => step.target == null)).toBe(true);
    }
  );

  test.each(['standard', 'beginner'] as const)(
    '%s test fills the available time and measures the same stages',
    (protocol) => {
      const original = analyzeBaseline(recording(protocol), meta)!;
      for (const total of [960, 961, 2700, 4 * 60 * 60]) {
        const source = recording(protocol, total);
        expect(workoutTotals(source.workout).seconds).toBe(total);
        expect(isBaselineTest(source.workout)).toBe(true);
        expect(parseWorkout(source.workout).ok).toBe(true);
        const result = analyzeBaseline(source, meta)!;
        expect(result.valid).toBe(true);
        expect(result.stages).toEqual(original.stages);
      }
      const extended = baselineWorkout('baseline01', protocol, 'Kayaking', false, 2700);
      expect(baselineInstruction(extended, extended.blocks[0].steps.length - 1)).toContain(
        'Continue paddling easily'
      );
      const altered = JSON.parse(JSON.stringify(extended));
      altered.blocks[0].steps[3].end.seconds -= 10;
      expect(isBaselineTest(altered)).toBe(false);
    }
  );

  test('derives all targets from the 4-minute effort', () => {
    const baseline = baselineOf();
    expect(baseline.distanceMeters).toBe(1000);
    expect(Math.round(500 / baseline.thresholdSpeed)).toBe(140);
    expect(baseline.provisional).toBe(true);
    expect(baselineTargets(baseline, 'easy')).toEqual({
      pace: { lo: 156, hi: 175 },
      planPace: 165,
      power: { lo: 52, hi: 73 },
      spm: { lo: 52, hi: 60 },
    });
    expect(baselineTargets(baseline, 'steady')).toMatchObject({
      pace: { lo: 146, hi: 156 },
      power: { lo: 73, hi: 89 },
      spm: { lo: 58, hi: 66 },
    });
    expect(baselineTargets(baseline, 'threshold')).toMatchObject({
      pace: { lo: 137, hi: 146 },
      power: { lo: 89, hi: 107 },
      spm: { lo: 63, hi: 71 },
    });
    expect(baselineTargets(baseline, 'hard')).toMatchObject({
      pace: { lo: 127, hi: 137 },
      power: { lo: 107, hi: 134 },
      spm: { lo: 68, hi: 76 },
    });
    expect(nextRetestAt(baseline) - baseline.testedAt).toBe(28 * BASELINE_DAY_MS);
  });

  test('rejects interrupted tests and missing distance', () => {
    const paused = recording();
    paused.pauses = [{ startedAt: START + 500_000, endedAt: START + 510_000 }];
    expect(analyzeBaseline(paused, meta)?.valid).toBe(false);

    const skipped = recording();
    skipped.steps = skipped.steps.map((step, i) =>
      i === 3 ? { ...step, outcome: 'skipped', seconds: 100 } : step
    );
    expect(analyzeBaseline(skipped, meta)?.valid).toBe(false);

    const missing = recording();
    missing.samples = missing.samples.map((s) => ({
      ...s,
      distanceMeters: null,
    }));
    expect(analyzeBaseline(missing, meta)?.valid).toBe(false);
  });

  test('leaves missing power and stroke rate without targets', () => {
    const source = recording();
    source.samples = source.samples.map((s) => ({
      ...s,
      instantaneousPowerWatts: null,
      strokeRateSpm: null,
      heartRateBpm: null,
    }));
    const baseline = baselineOf(source);
    expect(baselineTargets(baseline, 'steady')).toMatchObject({
      power: null,
      spm: null,
    });
    expect(baseline.peakHeartRateBpm).toBeNull();
  });

  test('uses a cautious estimate when the athlete held back', () => {
    const result = analyzeBaseline(recording(), meta)!;
    const full = baselineFromResult(result);
    const cautious = baselineFromResult(result, {
      bestEffort: false,
      conversational: false,
    });
    if (!full.ok || !cautious.ok) throw new Error('Expected valid baselines');
    expect(cautious.baseline.thresholdSpeed).toBeCloseTo(full.baseline.thresholdSpeed * 0.95);
    expect(cautious.baseline.cautious).toBe(true);
    expect(baselineTargets(cautious.baseline, 'easy')?.spm).toEqual({
      lo: 52,
      hi: 60,
    });
  });

  test('gentle test sets only easy and steady targets', () => {
    const result = analyzeBaseline(recording('beginner'), meta)!;
    const built = baselineFromResult(result, { conversationalStage: 2 });
    if (!built.ok) throw new Error(built.message);
    const easy = baselineTargets(built.baseline, 'easy')!;
    const steady = baselineTargets(built.baseline, 'steady')!;
    expect(easy.planPace / steady.planPace).toBeCloseTo(1.04, 1);
    expect(baselineTargets(built.baseline, 'threshold')).toBeNull();
    expect(baselineTargets(built.baseline, 'hard')).toBeNull();
    expect(baselineFromResult(result, { conversationalStage: -1 }).ok).toBe(false);
  });

  test('allows only the dedicated standard test as a new athlete’s hard workout', () => {
    const workout = baselineWorkout('baseline01', 'standard', 'Kayaking');
    expect(checkLoadLimits(workout, { now: START, history: [] }).ok).toBe(true);
    const recentHard = [
      {
        startedAt: START - 3600_000,
        activeSeconds: 960,
        distanceMeters: 2000,
        hard: true,
      },
    ];
    expect(checkLoadLimits(workout, { now: START, history: recentHard }).ok).toBe(false);
    const changed = {
      ...workout,
      blocks: [{ repeat: 1, steps: workout.blocks[0].steps.slice(0, 4) }],
    };
    expect(isBaselineTest(changed)).toBe(false);
    expect(checkLoadLimits(changed, { now: START, history: [], intensity: 'hard' }).ok).toBe(false);
  });

  test('adjusts after repeated training and ignores tired sessions', () => {
    const baseline = baselineOf();
    const target = baselineTargets(baseline, 'steady')!;
    const training = (day: number, feedback: BaselineTraining['feedback']): BaselineTraining => ({
      workoutId: `w${day}`,
      name: 'Steady',
      sport: 'Kayaking',
      startedAt: START + day * BASELINE_DAY_MS,
      endedAt: START + day * BASELINE_DAY_MS + 960_000,
      timeZone: 'UTC',
      ergometer: 'Whipr',
      resistanceLevel: 5,
      feedback,
      longSpeed: null,
      peakHeartRateBpm: null,
      segments: [
        {
          effort: 'steady',
          seconds: 600,
          distanceMeters: 2000,
          speed: 500 / target.planPace,
          powerWatts: null,
          spm: null,
          heartRateBpm: null,
          resistanceLevel: 5,
          completed: true,
          paused: false,
          distanceCoverage: 1,
          targetPace: target.planPace,
        },
      ],
    });
    const now = START + 10 * BASELINE_DAY_MS;
    expect(reviewBaselineTraining(baseline, [training(8, 'easier')], now)).toBeNull();
    const up = reviewBaselineTraining(
      baseline,
      [training(6, 'easier'), training(7, 'easier'), training(8, 'easier')],
      now
    );
    expect(up?.baseline.thresholdSpeed).toBeCloseTo(baseline.thresholdSpeed * 1.02);
    expect(
      reviewBaselineTraining(
        baseline,
        [training(6, 'easier'), training(7, 'easier'), training(8, 'tired')],
        now
      )
    ).toBeNull();
    const down = reviewBaselineTraining(
      baseline,
      [training(6, 'harder'), training(7, 'harder'), training(8, 'harder')],
      now
    );
    expect(down?.baseline.thresholdSpeed).toBeCloseTo(baseline.thresholdSpeed * 0.97);
  });
});

describe('baseline guidance and training analysis', () => {
  test('gives heart-rate guidance after the start of a step', () => {
    expect(heartRateGuidance('easy', 180)).toBe('Up to 125 bpm');
    expect(heartRateGuidance('steady', 180)).toBe('126–143 bpm');
    expect(heartRateGuidance('threshold', 180)).toBe('144–161 bpm');
    expect(heartRateGuidance('hard', 180)).toBe('162 bpm and above (informational)');
    expect(heartRateGuidance('hard', 180, 20)).toBeNull();
    expect(heartRateGuidance('easy', null)).toBeNull();
    expect(Object.keys(allBaselineTargets(baselineOf()))).toEqual([
      'easy',
      'steady',
      'threshold',
      'hard',
    ]);
  });

  test('can measure distance from pace readings', () => {
    const source = recording();
    source.samples = source.samples.map((s, i, all) => ({
      ...s,
      distanceMeters: null,
      instantaneousPaceSecondsPer500m:
        i + 1 < all.length && all[i + 1].distanceMeters! > s.distanceMeters!
          ? 500 / (all[i + 1].distanceMeters! - s.distanceMeters!)
          : null,
    }));
    const result = analyzeBaseline(source, meta)!;
    expect(result.valid).toBe(true);
    expect(result.stages[1].distanceMeters).toBeCloseTo(1000, 0);
  });

  test('analyzes repeated training steps and adjusts stroke rate', () => {
    const baseline = baselineOf();
    const source = recording();
    const workout = {
      ...source.workout,
      blocks: [
        {
          repeat: 4,
          steps: [
            {
              kind: 'paddle' as const,
              end: { type: 'time' as const, seconds: 180 },
              target: { type: 'pace' as const, secondsPer500m: 151 },
            },
            {
              kind: 'rest' as const,
              end: { type: 'time' as const, seconds: 60 },
              target: null,
            },
          ],
        },
      ],
      coaching: {
        sport: 'Kayaking' as const,
        efforts: ['steady' as const, 'rest' as const],
        targets: allBaselineTargets(baseline),
      },
    };
    expect(parseWorkout(workout).ok).toBe(true);
    expect(coachedEffort(workout, 0, 1)).toBe('rest');
    const steps = Array.from({ length: 8 }, (_, i) => ({
      outcome: 'completed' as const,
      seconds: i % 2 === 0 ? 180 : 60,
      meters: 0,
    }));
    const segments = analyzeTraining({ ...source, workout, steps });
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      effort: 'steady',
      seconds: 720,
      targetPace: 151,
      completed: true,
    });
    expect(analyzeTraining(source)).toEqual([]);

    const workouts: BaselineTraining[] = [7, 8, 9].map((day) => ({
      workoutId: `training${day}`,
      name: 'Steady intervals',
      sport: 'Kayaking',
      startedAt: START + day * BASELINE_DAY_MS,
      endedAt: START + day * BASELINE_DAY_MS + 960_000,
      timeZone: 'UTC',
      ergometer: 'Whipr',
      resistanceLevel: 5,
      segments: segments.map((s) => ({ ...s, spm: 68, speed: 500 / 151 })),
      feedback: 'expected',
      longSpeed: null,
      peakHeartRateBpm: null,
    }));
    const adjustment = reviewBaselineTraining(baseline, workouts, START + 10 * BASELINE_DAY_MS);
    expect(adjustment?.baseline.spmAdjustments.steady).toBe(3);

    const easy = workouts.slice(0, 2).map((w) => ({
      ...w,
      startedAt: w.startedAt - 5 * BASELINE_DAY_MS,
      endedAt: w.endedAt - 5 * BASELINE_DAY_MS,
      feedback: 'harder' as const,
      segments: w.segments.map((s) => ({ ...s, effort: 'easy' as const })),
    }));
    expect(
      reviewBaselineTraining(baseline, easy, START + 5 * BASELINE_DAY_MS)?.baseline.thresholdSpeed
    ).toBeCloseTo(baseline.thresholdSpeed * 0.97);

    expect(parseWorkout({ ...workout, coaching: { sport: 'Swimming' } }).ok).toBe(false);
    expect(
      parseWorkout({
        ...workout,
        coaching: {
          ...workout.coaching,
          targets: { easy: { pace: { lo: 5, hi: 1 } } },
        },
      }).ok
    ).toBe(false);
  });

  test('rejects invalid baseline feedback and stages', () => {
    const result = analyzeBaseline(recording('beginner'), meta)!;
    expect(baselineFromResult({ ...result, valid: false, problem: 'Interrupted.' })).toEqual({
      ok: false,
      message: 'Interrupted.',
    });
    const gentle = baselineFromResult(result);
    expect(gentle.ok).toBe(true);
    expect(isBaselineSport('Kayaking')).toBe(true);
    expect(isBaselineSport('Swimming')).toBe(false);
    expect(baselineWorkout('baseline01', 'standard', 'Kayaking', true).name).toBe(
      '4-minute retest'
    );
  });
});
