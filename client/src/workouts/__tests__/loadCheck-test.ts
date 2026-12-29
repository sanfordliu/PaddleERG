import {
  bestPacesFromAccount,
  checkEditedWorkout,
  declaredIntensityForSave,
  loadHistoryFromAccount,
  usualStrokeRateFromAccount,
} from '../loadCheck';
import { paddle, seconds, workout } from '@/src/workouts/core/__tests__/fixtures';
import { builtInWorkout } from '@paddleerg/shared';
import type { AccountWorkout } from '@/src/account/types';

const plan = workout([{ repeat: 1, steps: [paddle(seconds(40 * 60))] }]);

test('a new athlete is warned when a session is longer than 30 minutes', () => {
  const result = checkEditedWorkout(plan, { history: [] });
  expect(result.ok).toBe(false);
  expect(result.violations.some((v) => v.id === 'new-user')).toBe(true);
});

test('a built-in easy workout with no pace can be saved by a new athlete', () => {
  const easy = builtInWorkout('builtin-easy-20')!.workout;
  const copy = { ...easy, id: 'copy-easy-20' };
  expect(declaredIntensityForSave(easy)).toBe('easy');
  expect(declaredIntensityForSave(copy, { builtInIntensity: 'easy' })).toBe('easy');
  expect(declaredIntensityForSave(copy)).toBe('easy');
  const result = checkEditedWorkout(copy, {
    history: [],
    intensity: declaredIntensityForSave(copy, { builtInIntensity: 'easy' }),
  });
  expect(result.ok).toBe(true);
});

test('an AI draft supplies effort when the converted steps have no pace', () => {
  const easy = {
    ...workout([{ repeat: 1, steps: [paddle(seconds(20 * 60))] }]),
    id: 'ai-easy-20',
  };
  const draft = {
    blocks: [{ repeat: 1, steps: [{ effort: 'easy' as const, endsBy: 'time' as const, amount: 1200 }] }],
    why: 'Easy aerobic work.',
  };
  expect(declaredIntensityForSave(easy, { draft })).toBe('easy');
  expect(
    checkEditedWorkout(easy, { history: [], intensity: declaredIntensityForSave(easy, { draft }) }).ok
  ).toBe(true);
});

test('account history keeps only paddleerg sessions from the last 30 days', () => {
  const now = Date.parse('2026-12-27T12:00:00Z');
  const row = (over: Partial<AccountWorkout> & { startedAt: number; source?: 'paddleerg' | 'file' }): AccountWorkout =>
    ({
      id: 'w',
      savedAt: now,
      sampleChunks: 0,
      sampleCount: 0,
      effortRating: 3,
      notes: null,
      excludedFromBands: false,
      calculated: null,
      summary: {
        formatVersion: 2,
        appVersion: null,
        source: over.source ?? 'paddleerg',
        sportType: 'Kayaking',
        startedAt: over.startedAt,
        endedAt: over.startedAt + 1,
        timeZone: null,
        activeSeconds: 1200,
        totalsFrom: 'session',
        distanceMeters: 3000,
        strokeCount: null,
        energyKcal: null,
        averagePaceSecondsPer500m: null,
        bestPaceSecondsPer500m: null,
        averagePowerWatts: null,
        bestPowerWatts: null,
        averageStrokeRateSpm: null,
        bestStrokeRateSpm: null,
        heartRateSource: null,
        averageHeartRateBpm: null,
        maxHeartRateBpm: null,
        heartRateGoodShare: null,
        ergName: null,
        resistanceLevel: null,
        plannedName: null,
      },
    }) as AccountWorkout;
  const history = loadHistoryFromAccount(
    [
      row({ startedAt: now - 86_400_000 }),
      row({ startedAt: now - 86_400_000, source: 'file' }),
      row({ startedAt: now - 40 * 86_400_000 }),
    ],
    now,
    180
  );
  expect(history).toHaveLength(1);
});

test('usual stroke rate averages paddleerg sessions', () => {
  const now = Date.parse('2026-12-27T12:00:00Z');
  const row = (spm: number | null, source: 'paddleerg' | 'file' = 'paddleerg'): AccountWorkout =>
    ({
      excludedFromBands: false,
      summary: { source, averageStrokeRateSpm: spm, startedAt: now },
    }) as AccountWorkout;
  expect(usualStrokeRateFromAccount([row(28), row(32), row(null), row(40, 'file')])).toBe(30);
  expect(usualStrokeRateFromAccount([row(null)])).toBeNull();
});

test('best paces come from calculated efforts', () => {
  const workout = {
    calculated: { version: 2, effort: { bestSpeed: { 60: 4, 180: 3.5 } } },
  } as AccountWorkout;
  expect(bestPacesFromAccount([workout])).toEqual({ 60: 125, 180: 143 });
  expect(
    bestPacesFromAccount([
      { calculated: { version: 2, effort: { bestSpeed: { 60: 5 } } } } as AccountWorkout,
      workout,
    ])
  ).toEqual({ 60: 100, 180: 143 });
});

test('hard sessions need an even effort and a high rating or heart rate', () => {
  const now = Date.parse('2026-12-27T12:00:00Z');
  const row = (over: Record<string, unknown>): AccountWorkout =>
    ({
      excludedFromBands: false,
      effortRating: 3,
      calculated: {
        version: 2,
        effort: { even: true, activeSeconds: 900, sustainedHr: 160 },
      },
      summary: {
        source: 'paddleerg',
        startedAt: now - 1000,
        activeSeconds: 900,
        distanceMeters: 2000,
      },
      ...over,
    }) as AccountWorkout;
  expect(loadHistoryFromAccount([row({ effortRating: 8 })], now, 180)[0]?.hard).toBe(true);
  expect(loadHistoryFromAccount([row({})], now, 180)[0]?.hard).toBe(true);
  expect(loadHistoryFromAccount([row({})], now, null)[0]?.hard).toBe(false);
  expect(
    loadHistoryFromAccount(
      [row({ calculated: { version: 2, effort: { even: false, activeSeconds: 900 } } })],
      now,
      180
    )[0]?.hard
  ).toBe(false);
});

test('a copied built-in keeps the built-in effort when steps have no pace', () => {
  const easy = builtInWorkout('builtin-easy-20')!.workout;
  expect(declaredIntensityForSave({ ...easy, id: 'handmade-copy' })).toBe('easy');
  expect(declaredIntensityForSave(workout([{ repeat: 1, steps: [paddle(seconds(600))] }]))).toBeUndefined();
});
