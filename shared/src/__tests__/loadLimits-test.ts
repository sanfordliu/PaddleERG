import {
  LOAD_LIMIT_NOTICE,
  MEDICAL_HELP_MESSAGE,
  checkLoadLimits,
  intensityForPace,
  loadWorkoutTotals,
  workoutIntensity,
  type LoadContext,
  type LoadHistorySession,
} from '../loadLimits';
import { meters, paddle, rest, seconds, strokes, workout } from './fixtures';

const NOW = Date.parse('2026-12-27T12:00:00Z');
const HOUR = 3_600_000;
const DAY = 86_400_000;

const easy20 = workout([{ repeat: 1, steps: [paddle(seconds(20 * 60))] }]);
const easy40 = workout([{ repeat: 1, steps: [paddle(seconds(40 * 60))] }]);
const steady20 = workout([{ repeat: 1, steps: [paddle(seconds(20 * 60))] }]);
const hard20 = workout([
  {
    repeat: 1,
    steps: [paddle(seconds(20 * 60), { type: 'pace', secondsPer500m: 140 })],
  },
]);
const longDistance = workout([
  {
    repeat: 1,
    steps: [paddle(meters(12_000), { type: 'pace', secondsPer500m: 180 })],
  },
]);
const open = workout([{ repeat: 1, steps: [paddle({ type: 'manual' })] }]);
const paced500 = workout([
  {
    repeat: 4,
    steps: [paddle(meters(500), { type: 'pace', secondsPer500m: 140 }), rest(seconds(90))],
  },
]);

function session(
  daysAgo: number,
  activeSeconds: number,
  extra: Partial<LoadHistorySession> = {}
): LoadHistorySession {
  return {
    startedAt: NOW - daysAgo * DAY,
    activeSeconds,
    distanceMeters: extra.distanceMeters ?? 4000,
    hard: extra.hard ?? false,
  };
}

/**
 * Four weeks of training, with this week still light enough for a 20-minute session.
 * Longest session is 60 minutes and 5,000 m.
 */
const trained: LoadHistorySession[] = [
  session(2, 20 * 60, { distanceMeters: 4000 }),
  session(9, 60 * 60, { distanceMeters: 5000 }),
  session(16, 60 * 60, { distanceMeters: 5000 }),
  session(23, 60 * 60, { distanceMeters: 5000 }),
];

function ctx(partial: Partial<LoadContext> = {}): LoadContext {
  return {
    now: NOW,
    history: trained,
    thresholdPaceSecondsPer500m: 150,
    intensity: 'easy',
    ...partial,
  };
}

function ids(workoutToCheck: typeof easy20, context: LoadContext) {
  return checkLoadLimits(workoutToCheck, context).violations.map((v) => v.id);
}

describe('intensity', () => {
  test('reads pace bands from threshold speed', () => {
    // threshold 150 s/500 m. Easy is slower than 150/0.9 ≈ 167. Steady to 150/0.96 ≈ 156.
    expect(intensityForPace(180, 150)).toBe('easy');
    expect(intensityForPace(160, 150)).toBe('steady');
    expect(intensityForPace(150, 150)).toBe('threshold');
    expect(intensityForPace(140, 150)).toBe('hard');
  });

  test('uses the hardest paddle step, or a declared effort', () => {
    const mixed = workout([
      {
        repeat: 2,
        steps: [
          paddle(seconds(60), { type: 'pace', secondsPer500m: 180 }),
          paddle(seconds(60), { type: 'pace', secondsPer500m: 140 }),
        ],
      },
    ]);
    expect(workoutIntensity(mixed, 150)).toBe('hard');
    expect(workoutIntensity(easy20, 150)).toBe('unknown');
    expect(workoutIntensity(easy20, 150, 'steady')).toBe('steady');
    expect(workoutIntensity(workout([{ repeat: 1, steps: [rest(seconds(60))] }]), 150)).toBe(
      'unknown'
    );
  });
});

describe('checkLoadLimits', () => {
  test('states that the limits do not make a workout safe for everyone', () => {
    expect(LOAD_LIMIT_NOTICE).toMatch(/do not make a workout safe for everyone/);
  });

  test('accepts a short easy session for a trained athlete', () => {
    expect(checkLoadLimits(easy20, ctx())).toMatchObject({
      ok: true,
      restOnly: false,
      medicalHelp: false,
      violations: [],
    });
  });

  test('rejects a session more than 10% longer or farther than the last 30 days', () => {
    const long = workout([{ repeat: 1, steps: [paddle(seconds(70 * 60))] }]);
    expect(ids(long, ctx({ intensity: 'easy' }))).toContain('session-length');
    expect(
      ids(longDistance, ctx({ intensity: 'easy', history: trained }))
    ).toContain('session-length');
    // Exactly 10% over the 60-minute longest session is allowed: 66 minutes.
    const atCap = workout([{ repeat: 1, steps: [paddle(seconds(66 * 60))] }]);
    expect(ids(atCap, ctx())).not.toContain('session-length');
  });

  test('caps new or returning users at 30 minutes, easy or steady', () => {
    const fresh = ctx({ history: [session(2, 20 * 60)], intensity: 'easy' });
    expect(ids(easy20, fresh)).toEqual([]);
    expect(ids(easy40, fresh)).toContain('new-user');
    expect(ids(hard20, ctx({ history: [], intensity: undefined }))).toEqual(
      expect.arrayContaining(['new-user'])
    );
    expect(ids(steady20, ctx({ history: [], intensity: 'steady' }))).toEqual([]);
    // Sessions older than 30 days do not count, so a returning user is treated as new.
    expect(
      ids(easy40, ctx({ history: [session(40, 60 * 60)], intensity: 'easy' }))
    ).toContain('new-user');
  });

  test('limits hard sessions to 3 in 7 days, with 48 hours between them', () => {
    const recentHard = ctx({
      intensity: 'hard',
      history: [
        ...trained,
        { startedAt: NOW - 24 * HOUR, activeSeconds: 20 * 60, distanceMeters: 4000, hard: true },
      ],
    });
    expect(ids(hard20, recentHard)).toContain('hard-sessions');

    const spaced = ctx({
      intensity: 'hard',
      history: [
        session(3, 20 * 60, { hard: true }),
        session(6, 20 * 60, { hard: true }),
        session(10, 20 * 60, { hard: true }),
      ],
    });
    expect(ids(hard20, spaced)).not.toContain('hard-sessions');

    const threeThisWeek = ctx({
      intensity: 'hard',
      history: [
        ...trained,
        session(1, 20 * 60, { hard: true }),
        session(3, 20 * 60, { hard: true }),
        session(5, 20 * 60, { hard: true }),
      ],
    });
    expect(ids(hard20, threeThisWeek)).toContain('hard-sessions');
    expect(ids(easy20, { ...threeThisWeek, intensity: 'easy' })).not.toContain('hard-sessions');
  });

  test('keeps weekly time within 20% of the 4-week average', () => {
    // 4 weeks of 2 hours each: average 2 hours. Cap is 2.4 hours this week.
    const history = [
      session(1, 2 * 3600),
      session(8, 2 * 3600),
      session(15, 2 * 3600),
      session(22, 2 * 3600),
    ];
    const alreadyLong = ctx({ history, intensity: 'easy' });
    // 2 hours already this week, plus 40 minutes, is over the 2.4 hour cap.
    expect(ids(easy40, alreadyLong)).toContain('weekly-time');

    const lightWeek = ctx({
      history: [session(8, 2 * 3600), session(15, 2 * 3600), session(22, 2 * 3600)],
      intensity: 'easy',
    });
    // Average is 1.5 hours, cap 1.8 hours, this week is empty, 20 minutes fits.
    expect(ids(easy20, lightWeek)).not.toContain('weekly-time');
  });

  test('never sets a pace faster than the best for that duration', () => {
    const history = trained;
    expect(
      ids(
        paced500,
        ctx({
          history,
          intensity: undefined,
          bestPaceSecondsPer500m: { 180: 145 },
        })
      )
    ).toContain('pace');
    expect(
      ids(
        paced500,
        ctx({
          history,
          intensity: undefined,
          bestPaceSecondsPer500m: { 180: 140 },
        })
      )
    ).not.toContain('pace');
    // No best for that length: the pace check is skipped.
    expect(ids(paced500, ctx({ history, intensity: undefined }))).not.toContain('pace');
    const openPace = workout([
      { repeat: 1, steps: [paddle({ type: 'manual' }, { type: 'pace', secondsPer500m: 120 })] },
    ]);
    expect(
      ids(openPace, ctx({ history, intensity: undefined, bestPaceSecondsPer500m: { 60: 130 } }))
    ).toContain('pace');
  });

  test('allows only an easy workout when tired or sore', () => {
    expect(ids(easy20, ctx({ feeling: 'tired' }))).toEqual([]);
    expect(ids(steady20, ctx({ feeling: 'sore', intensity: 'steady' }))).toContain('feeling');
  });

  test('allows rest only when ill or in pain', () => {
    const ill = checkLoadLimits(easy20, ctx({ feeling: 'ill' }));
    expect(ill).toMatchObject({ ok: false, restOnly: true, medicalHelp: false });
    expect(ill.violations.map((v) => v.id)).toEqual(['illness']);
    expect(checkLoadLimits(easy20, ctx({ feeling: 'pain' })).restOnly).toBe(true);
  });

  test('offers no workout and asks for medical help after warning signs', () => {
    for (const feeling of ['chest-pain', 'fainting', 'breathless'] as const) {
      const result = checkLoadLimits(easy20, ctx({ feeling }));
      expect(result).toMatchObject({
        ok: false,
        restOnly: true,
        medicalHelp: true,
        message: MEDICAL_HELP_MESSAGE,
      });
    }
  });

  test('rejects a workout whose length cannot be checked', () => {
    expect(ids(open, ctx())).toContain('unknown-length');
  });

  test('estimates stroke length from the usual stroke rate', () => {
    const byStroke = workout([{ repeat: 1, steps: [paddle(strokes(600))] }]);
    expect(loadWorkoutTotals(byStroke, { usualStrokeRateSpm: 30, thresholdPaceSecondsPer500m: 150 }).seconds).toBe(
      20 * 60
    );
    expect(ids(byStroke, ctx({ usualStrokeRateSpm: 30 }))).not.toContain('unknown-length');
    expect(ids(byStroke, ctx())).toContain('unknown-length');
  });

  test('estimates a distance session from threshold pace', () => {
    const openDistance = workout([
      { repeat: 4, steps: [paddle(meters(500)), rest(seconds(90))] },
    ]);
    expect(
      loadWorkoutTotals(openDistance, { thresholdPaceSecondsPer500m: 150 }).seconds
    ).toBeGreaterThan(0);
    expect(ids(openDistance, ctx({ intensity: 'threshold' }))).not.toContain('unknown-length');
    expect(ids(openDistance, ctx({ intensity: 'threshold', thresholdPaceSecondsPer500m: null }))).toContain(
      'unknown-length'
    );
  });

  test('blocks a hard session after hard training done elsewhere', () => {
    expect(ids(hard20, ctx({ intensity: 'hard', otherTraining: 'hard' }))).toContain('other-training');
    expect(ids(easy20, ctx({ otherTraining: 'hard' }))).not.toContain('other-training');
  });
});
