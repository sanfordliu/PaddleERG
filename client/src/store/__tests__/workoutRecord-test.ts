import type { WorkoutSample } from '@/src/ble/types';
import { createWorkoutId, inferRecording, readSavedWorkout } from '@/src/store/workoutRecord';

const START = Date.parse('2026-01-01T12:00:00.000Z');

/** One sample a second. `pauses` maps an active second to the pause length that precedes it. */
function legacySamples(activeSeconds: number, pauses: Record<number, number> = {}, hr?: number) {
  const samples: WorkoutSample[] = [];
  let shift = 0;
  for (let s = 0; s <= activeSeconds; s += 1) {
    shift += (pauses[s] ?? 0) * 1000;
    samples.push({
      // Notifications land part-way through a second, as they do on a real ERG.
      t: START + shift + s * 1000 + ((s * 137) % 900),
      metrics: { elapsedSeconds: s, distanceMeters: s * 3, ...(hr ? { heartRateBpm: hr } : {}) },
    });
  }
  return samples;
}

describe('inferRecording', () => {
  test('finds no pause in an unbroken workout', () => {
    expect(inferRecording(START, legacySamples(120))).toEqual({
      startedAt: START,
      pauses: [],
      heartRateSource: null,
    });
  });

  test('recovers the real start and each pause within a second', () => {
    const samples = legacySamples(60, { 20: 30, 45: 90 });
    const { startedAt, pauses } = inferRecording(START + 120_000, samples);
    expect(startedAt).toBe(START);
    expect(pauses).toHaveLength(2);
    const lengths = pauses.map((p) => p.endedAt - p.startedAt);
    expect(Math.abs(lengths[0] - 30_000)).toBeLessThan(1000);
    expect(Math.abs(lengths[1] - 90_000)).toBeLessThan(1000);
  });

  test('finds a pause after the last sample', () => {
    const { pauses } = inferRecording(START + 40_000, legacySamples(10));
    expect(pauses).toHaveLength(1);
    expect(Math.abs(pauses[0].endedAt - pauses[0].startedAt - 40_000)).toBeLessThan(1000);
  });
});

describe('stored workout migration', () => {
  test('upgrades an old workout and keeps every original value', () => {
    const samples = legacySamples(60, { 30: 25 }, 141);
    const metrics = { elapsedSeconds: 60, distanceMeters: 180, strokeCount: 40 };
    const old = { startedAt: START + 25_000, endedAt: START + 85_000, metrics, samples };
    const saved = readSavedWorkout(old, 0);
    expect(saved).toMatchObject({
      version: 1,
      startedAt: START,
      endedAt: START + 85_000,
      metrics,
      sportType: null,
      effortRating: null,
      heartRateSource: 'unknown',
    });
    expect(saved.samples).toBe(samples);
    expect(saved.pauses).toHaveLength(1);
  });

  test('gives old workouts IDs that are unique and stable across repeated upgrades', () => {
    const old = { startedAt: START, endedAt: START + 1000, metrics: {}, samples: [] };
    const ids = [old, old].map((w, i) => readSavedWorkout(w, i).id);
    expect(new Set(ids).size).toBe(2);
    expect([old, old].map((w, i) => readSavedWorkout(w, i).id)).toEqual(ids);
  });

  test('leaves current and newer workouts untouched', () => {
    const current = { ...readSavedWorkout({ startedAt: START }, 0), id: 'abc', version: 7 };
    expect(readSavedWorkout(current, 3)).toBe(current);
  });

  test('keeps an incomplete workout instead of dropping it', () => {
    expect(readSavedWorkout({}, 4)).toMatchObject({ samples: [], metrics: {}, pauses: [] });
  });
});

test('createWorkoutId is unique with and without crypto.randomUUID', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const make = () => new Set(Array.from({ length: 500 }, createWorkoutId)).size;
  expect(make()).toBe(500);
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
  expect(make()).toBe(500);
  if (original) Object.defineProperty(globalThis, 'crypto', original);
});
