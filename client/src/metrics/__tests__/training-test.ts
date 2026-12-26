import {
  EMPTY_TRAINING,
  acceptChange,
  addEffort,
  declineChange,
  markSeen,
  paceBands,
  recentCounts,
  resolveTarget,
  thresholdPace,
  undoChange,
  type TrainingContext,
  type TrainingState,
} from '@/src/metrics/trainingBands';
import { summarizeEffort, type WorkoutEffort } from '@/src/metrics/trainingEfforts';
import { describeChange } from '@/src/metrics/trainingNotes';
import type { WorkoutSample } from '@/src/ble/types';

const DAY = 86_400_000;
const START = new Date(2026, 5, 1, 12).getTime();
const AGE_36: TrainingContext = { birthYear: new Date().getFullYear() - 36, manualMaxHr: null }; // max 183
const NO_AGE: TrainingContext = { birthYear: null, manualMaxHr: null };

type Part = { seconds: number; speed: number; hr?: number | ((second: number) => number) };

/** One sample a second. Heart rate alternates by a beat so it does not look frozen. */
function record(parts: Part[], startedAt = START): WorkoutSample[] {
  const samples: WorkoutSample[] = [{ t: startedAt, metrics: { elapsedSeconds: 0, distanceMeters: 0 } }];
  let second = 0;
  let distance = 0;
  for (const { seconds, speed, hr } of parts) {
    for (let i = 0; i < seconds; i++) {
      second += 1;
      distance += speed;
      const bpm = typeof hr === 'function' ? hr(i) : hr == null ? undefined : hr + (second % 2);
      samples.push({
        t: startedAt + second * 1000,
        metrics: { elapsedSeconds: second, distanceMeters: distance, heartRateBpm: bpm },
      });
    }
  }
  return samples;
}

function effort(
  day: number,
  parts: Part[],
  { rating = null, sport = 'Rowing' as const }: { rating?: number | null; sport?: 'Rowing' } = {}
): WorkoutEffort {
  const startedAt = START + day * DAY;
  const samples = record(parts, startedAt);
  return summarizeEffort({
    id: `w${day}-${samples.length}`,
    sportType: sport,
    endedAt: samples[samples.length - 1].t,
    effortRating: rating,
    samples,
    pauses: [],
  });
}

const run = (efforts: WorkoutEffort[], ctx = AGE_36, from: TrainingState = EMPTY_TRAINING) =>
  efforts.reduce((s, e) => addEffort(s, e, ctx), from);

/** 10 even minutes. Threshold speed is speed / (1 + 40 / 600). */
const tenMinutes = (day: number, speed: number, rating: number | null = 10) =>
  effort(day, [{ seconds: 600, speed }], { rating });

/** Rowing bands accepted from a 4 m/s test: threshold 133.3 s per 500 m. */
const tested = (ctx = AGE_36) => acceptChange(run([tenMinutes(0, 4)], ctx), 'Rowing');
const BASE = 500 / (4 / (1 + 40 / 600));

describe('summarizeEffort', () => {
  test('finds best speeds and ignores an easy warm-up', () => {
    const e = effort(0, [{ seconds: 300, speed: 2 }, { seconds: 600, speed: 4 }, { seconds: 300, speed: 2 }]);
    expect(e.bestSpeed[60]).toBeCloseTo(4);
    expect(e.bestSpeed[600]).toBeCloseTo(4);
    expect(e.bestSpeed[900]).toBeCloseTo((600 * 4 + 300 * 2) / 900);
    expect(e.bestSpeed[1800]).toBeUndefined();
    expect(e).toMatchObject({ even: true, activeSeconds: 1200, peakHr: null, sustainedHr: null });
  });

  test('ignores metres added during a pause and impossible jumps', () => {
    const samples = record([{ seconds: 600, speed: 3 }]).map((s, i) => ({
      t: s.t + (i > 300 ? 60_000 : 0),
      metrics: {
        ...s.metrics,
        distanceMeters: s.metrics.distanceMeters! + (i > 300 ? 7 : 0) + (i > 400 ? 500 : 0),
      },
    }));
    const pause = { startedAt: START + 300_000, endedAt: START + 360_000 };
    const e = summarizeEffort({
      id: 'p', sportType: 'Rowing', endedAt: START, effortRating: null, samples, pauses: [pause],
    });
    expect(e.bestSpeed[60]).toBeCloseTo(3);
    expect(e.bestSpeed[600]).toBeCloseTo((597 * 3) / 600);
  });

  describe('metres that were not paddled during the workout', () => {
    const parts = [{ seconds: 300, speed: 2.5 }, { seconds: 600, speed: 3.36 }, { seconds: 60, speed: 2.5 }];
    const summarize = (samples: WorkoutSample[], pauses: { startedAt: number; endedAt: number }[] = []) =>
      summarizeEffort({
        id: 'x', sportType: 'Rowing', endedAt: START, effortRating: 10, samples, pauses,
      });
    /** Add metres to every reading from an index on. */
    const addFrom = (samples: WorkoutSample[], index: number, metres: number) =>
      samples.map((s, i) => ({
        ...s,
        metrics: { ...s.metrics, distanceMeters: s.metrics.distanceMeters! + (i >= index ? metres : 0) },
      }));
    const clean = summarize(record(parts));

    test.each([
      ['already in the first reading', 0],
      ['arriving just after the first reading', 1],
    ])('metres from before Start, %s, change nothing', (_, index) => {
      const inflated = summarize(addFrom(record(parts), index, 10_600));
      expect(inflated.bestSpeed[600]).toBeCloseTo(3.36, 6);
      expect(inflated.bestSpeed[900]).toBeCloseTo(clean.bestSpeed[900]!, 1);
      const pace = (e: WorkoutEffort) => run([e]).asking.Rowing?.next.value;
      expect(pace(inflated)).toBeCloseTo(pace(clean)!, 6);
    });

    /** Pause at 600 s for 60 s while the ERG keeps counting. */
    const pause = { startedAt: START + 600_500, endedAt: START + 660_500 };
    const paused = (metres: number) =>
      addFrom(record(parts), 601, metres).map((s, i) => (i > 600 ? { ...s, t: s.t + 60_000 } : s));

    test.each([3, 150])('%i metres gained across a pause are never counted', (metres) => {
      const e = summarize(paused(metres), [pause]);
      expect(e.bestSpeed[600]).toBeLessThanOrEqual(3.36 + 1e-9);
      expect(e.bestSpeed[600]).toBeGreaterThan(3.36 * 0.99);
      for (const best of Object.values(e.bestSpeed)) expect(best).toBeLessThanOrEqual(3.36 + 1e-9);
    });

    test('nor when the first reading after the pause still has the old distance', () => {
      // A strap reading comes first, then the ERG reports 40 s later: (150 + 134) / 40 looks real.
      const samples = paused(150).filter((_, i) => i <= 601 || i > 640);
      samples[601].metrics.distanceMeters = samples[600].metrics.distanceMeters;
      const e = summarize(samples, [pause]);
      for (const best of Object.values(e.bestSpeed)) expect(best).toBeLessThanOrEqual(3.36 + 1e-9);
    });
  });

  test('intervals with rests are not an even effort', () => {
    const set = [{ seconds: 120, speed: 4.5 }, { seconds: 90, speed: 0.5 }];
    expect(effort(0, [...set, ...set, ...set, ...set]).even).toBe(false);
  });

  test('peak heart rate must be held for 10 seconds', () => {
    const peak = (hr: (i: number) => number) => effort(0, [{ seconds: 600, speed: 3, hr }]).peakHr;
    const base = (i: number) => 150 + (i % 2);
    expect(peak((i) => (i >= 300 && i < 305 ? 215 : base(i)))).toBe(150);
    expect(peak((i) => (i >= 300 && i < 315 ? 190 : base(i)))).toBe(190);
  });

  test('drops frozen, zero and mostly missing heart rate', () => {
    const summary = (hr: (i: number) => number) => effort(0, [{ seconds: 600, speed: 3, hr }]);
    expect(summary(() => 199)).toMatchObject({ peakHr: null, sustainedHr: null });
    expect(summary(() => 0)).toMatchObject({ peakHr: null, sustainedHr: null });
    expect(summary((i) => (i % 3 ? 0 : 160 + (i % 2)))).toMatchObject({ peakHr: null });
    expect(summary((i) => (i < 60 ? 0 : 160 + (i % 2)))).toMatchObject({ peakHr: 160, sustainedHr: 161 });
  });

  test('no readings at all gives an empty summary', () => {
    expect(effort(0, [])).toMatchObject({ bestSpeed: {}, even: false, peakHr: null });
  });
});

describe('thresholdPace', () => {
  test('recovers a known threshold from a short and a long effort', () => {
    // Threshold 3.2 m/s with a 50 s reserve: 160 m on top of what the threshold covers.
    const v = (t: number) => 3.2 * (1 + 50 / t);
    const result = thresholdPace([
      effort(0, [{ seconds: 300, speed: v(300) }]),
      effort(1, [{ seconds: 1200, speed: v(1200) }]),
    ]);
    expect(result?.pace).toBeCloseTo(500 / 3.2, 1);
    expect(result?.confident).toBe(true);
  });

  test('one even effort gives a slower, cautious estimate', () => {
    const result = thresholdPace([effort(0, [{ seconds: 1200, speed: 3.3 }])]);
    expect(result?.pace).toBeCloseTo(500 / (3.3 / (1 + 40 / 1200)), 1);
    expect(result?.confident).toBe(false);
  });

  test('needs 10 minutes', () => {
    expect(thresholdPace([effort(0, [{ seconds: 500, speed: 4 }])])).toBeNull();
  });
});

describe('pace bands', () => {
  test('the first bands wait for a proven hard effort, then ask', () => {
    const easy = run([0, 1, 2, 3].map((d) => tenMinutes(d, 3, 2)));
    expect(easy.bands.Rowing ?? easy.asking.Rowing).toBeUndefined();
    expect(recentCounts(easy, 'Rowing', AGE_36, START + 4 * DAY)).toEqual({ workouts: 4, hard: 0 });

    const asked = run([tenMinutes(4, 4)], AGE_36, easy);
    expect(asked.bands.Rowing).toBeUndefined();
    expect(asked.asking.Rowing).toMatchObject({ from: null, reason: 'first' });
    expect(acceptChange(asked, 'Rowing').bands.Rowing?.value).toBeCloseTo(BASE, 1);
  });

  test('heart rate can prove an effort was hard, but not when max HR is a guess', () => {
    const hard = effort(0, [{ seconds: 600, speed: 4, hr: 165 }]);
    expect(run([hard]).asking.Rowing).toBeDefined();
    expect(run([hard], NO_AGE).asking.Rowing).toBeUndefined();
  });

  test('easy workouts never lower bands, however many there are', () => {
    const after = run([1, 2, 3, 4, 5, 6].map((d) => tenMinutes(d, 2.5, 2)), AGE_36, tested());
    expect(after.bands).toEqual(tested().bands);
    expect(after.asking).toEqual({});
  });

  test('bands stay when the best effort is older than 90 days', () => {
    const after = run([tenMinutes(120, 2.5, 2)], AGE_36, tested());
    expect(after.bands).toEqual(tested().bands);
  });

  test('a slightly better effort raises bands on its own and can be undone', () => {
    const raised = run([tenMinutes(1, 4.08, null)], AGE_36, tested());
    expect(raised.bands.Rowing?.value).toBeCloseTo(BASE / 1.02, 1);
    expect(raised.applied.Rowing).toMatchObject({ reason: 'best-effort' });
    expect(markSeen(raised, 'Rowing').applied.Rowing?.seen).toBe(true);

    const undone = undoChange(raised, 'Rowing', START + 1.5 * DAY);
    expect(undone.bands).toEqual(tested().bands);
    // The undone workout does not come back with the next one.
    expect(run([tenMinutes(2, 3, 2)], AGE_36, undone).bands).toEqual(tested().bands);
  });

  test('a much better effort asks first, and declining sticks', () => {
    const asked = run([tenMinutes(1, 4.4)], AGE_36, tested());
    expect(asked.bands).toEqual(tested().bands);
    expect(asked.asking.Rowing).toMatchObject({ reason: 'best-effort' });
    const declined = declineChange(asked, 'Rowing', START + 1.5 * DAY);
    const later = run([tenMinutes(2, 3, 2)], AGE_36, declined);
    expect(later.asking).toEqual({});
    expect(later.bands).toEqual(tested().bands);
  });

  test('bands drop only when hard efforts on three days agree', () => {
    const slow = [3.88, 3.9, 3.86].map((v, i) => tenMinutes(i + 1, v));
    expect(run(slow.slice(0, 2), AGE_36, tested()).bands).toEqual(tested().bands);
    const lowered = run(slow, AGE_36, tested());
    expect(lowered.applied.Rowing).toMatchObject({ reason: 'hard-efforts-lower' });
    expect(lowered.bands.Rowing?.value).toBeCloseTo((BASE * 4) / 3.9, 1);
    // The old best does not raise them again.
    const next = run([tenMinutes(4, 3, 2)], AGE_36, lowered);
    expect(next.bands).toEqual(lowered.bands);
  });

  test('three hard efforts on one bad day, or one good one among them, change nothing', () => {
    const sameDay = [600, 601, 602].map((seconds) =>
      effort(1, [{ seconds, speed: 3.7 }], { rating: 10 })
    );
    expect(run(sameDay, AGE_36, tested()).bands).toEqual(tested().bands);
    const mixed = [tenMinutes(1, 3.8), tenMinutes(2, 4), tenMinutes(3, 3.8)];
    expect(run(mixed, AGE_36, tested()).bands).toEqual(tested().bands);
  });

  test('hard intervals and long endurance workouts are not used to lower bands', () => {
    const set = [{ seconds: 120, speed: 4 }, { seconds: 90, speed: 0.5 }];
    const intervals = [1, 2, 3].map((d) => effort(d, [...set, ...set, ...set, ...set], { rating: 10 }));
    const long = [4, 5, 6].map((d) => effort(d, [{ seconds: 5400, speed: 3.5 }], { rating: 7 }));
    expect(run([...intervals, ...long], AGE_36, tested()).bands).toEqual(tested().bands);
  });

  test('a large drop asks first', () => {
    const slow = [1, 2, 3].map((d) => tenMinutes(d, 3.5));
    const asked = run(slow, AGE_36, tested());
    expect(asked.bands).toEqual(tested().bands);
    expect(asked.asking.Rowing).toMatchObject({ reason: 'hard-efforts-lower' });
  });

  test('works without heart rate and ignores a workout without a sport', () => {
    expect(tested(NO_AGE).bands.maxHr).toBeUndefined();
    const old = { ...tenMinutes(1, 5), sportType: null };
    expect(run([old], AGE_36, tested()).bands).toEqual(tested().bands);
  });

  test('adding the same workout twice changes nothing', () => {
    const state = tested();
    expect(addEffort(state, state.efforts[0], AGE_36)).toBe(state);
  });
});

describe('max heart rate', () => {
  const withHr = (day: number, hr: number, rating: number | null = null) =>
    effort(day, [{ seconds: 600, speed: 3, hr }], { rating });

  test('a clean reading above the maximum raises it, and a lower one does not', () => {
    const raised = run([withHr(0, 186), withHr(1, 150)]);
    expect(raised.bands.maxHr).toMatchObject({ value: 186, atLeast: true });
    expect(raised.applied.maxHr).toMatchObject({ from: 183 });
    const undone = undoChange(raised, 'maxHr', START + 1.5 * DAY);
    expect(run([withHr(2, 150)], AGE_36, undone).bands.maxHr).toBeUndefined();
  });

  test('a jump of more than 5 bpm asks first', () => {
    const asked = run([withHr(0, 195)]);
    expect(asked.bands.maxHr).toBeUndefined();
    expect(asked.asking.maxHr).toMatchObject({ from: 183, next: { value: 195 } });
    expect(acceptChange(asked, 'maxHr').bands.maxHr?.value).toBe(195);
  });

  test('a maximum set by hand is never changed', () => {
    const state = run([withHr(0, 195)], { ...AGE_36, manualMaxHr: 180 });
    expect(state.bands.maxHr ?? state.asking.maxHr).toBeUndefined();
  });

  test('drops only after all-out efforts on three days agree', () => {
    const allOut = [174, 176, 175].map((hr, day) => withHr(day, hr, 10));
    expect(run(allOut.slice(0, 2)).asking.maxHr).toBeUndefined();
    expect(run(allOut).asking.maxHr).toMatchObject({ next: { value: 176 }, reason: 'hard-efforts-lower' });
    expect(run([0, 1, 2, 3].map((d) => withHr(d, 140, 2))).asking.maxHr).toBeUndefined();
  });
});

describe('using and describing bands', () => {
  test('bands surround the threshold pace', () => {
    expect(paceBands(120)).toEqual([
      { name: 'Easy', fast: 133, slow: 150 },
      { name: 'Steady', fast: 125, slow: 133 },
      { name: 'Threshold', fast: 118, slow: 125 },
      { name: 'Hard', fast: 109, slow: 118 },
    ]);
  });

  test('the pace target follows the steady band unless it was set by hand', () => {
    const cfg = { enabled: true, lo: 140, hi: 160, nearMargin: 10, userModified: false };
    expect(resolveTarget(cfg, 'pace', 120)).toEqual({ ...cfg, lo: 125, hi: 133 });
    expect(resolveTarget({ ...cfg, userModified: true }, 'pace', 120)).toMatchObject({ lo: 140 });
    expect(resolveTarget(cfg, 'power', 120)).toBe(cfg);
    expect(resolveTarget(cfg, 'avgPace', undefined)).toBe(cfg);
  });

  test('notes say what changed and why', () => {
    const first = run([tenMinutes(0, 4)]).asking.Rowing!;
    expect(describeChange(first, 'asking')).toBe(
      'Rowing: set your steady pace to 2:19–2:28 /500m? Based on your first hard effort of 10 minutes or more.'
    );
    expect(describeChange(first, 'applied')).toContain('is now 2:19–2:28');
    const raised = run([tenMinutes(1, 4.08)], AGE_36, tested()).applied.Rowing!;
    expect(describeChange(raised, 'applied')).toContain('changed from 2:19–2:28 to 2:16–2:25');
    expect(describeChange(raised, 'asking')).toContain('change your steady pace');
    expect(describeChange(raised, 'applied', true)).toContain('Your own pace target stays as it is.');
    const hr = run([effort(0, [{ seconds: 600, speed: 3, hr: 186 }])]).applied.maxHr!;
    expect(describeChange(hr, 'applied')).toContain('from 183 to 186 bpm');
    expect(describeChange(hr, 'asking')).toContain('from 183 to 186 bpm?');
  });
});
