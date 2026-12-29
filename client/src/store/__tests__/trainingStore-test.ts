import type { WorkoutSample } from '@/src/ble/types';
import { useAthleteStore } from '@/src/store/athleteStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import { readSavedWorkout, type SavedWorkout } from '@/src/store/workoutRecord';
import { useWorkoutStore } from '@/src/store/workoutStore';

const mockMemory = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockMemory.get(key) ?? null,
    setItem: async (key: string, value: string) => void mockMemory.set(key, value),
    removeItem: async (key: string) => void mockMemory.delete(key),
  },
}));
jest.mock('@/src/ble/adapter', () => ({ getBleAdapter: () => ({}), getHrBleAdapter: () => ({}) }));

const START = Date.parse('2026-06-01T12:00:00Z');
const DAY = 86_400_000;

function samples(startedAt: number, speed: number, hr: number): WorkoutSample[] {
  return Array.from({ length: 601 }, (_, i) => ({
    t: startedAt + i * 1000,
    metrics: { elapsedSeconds: i, distanceMeters: i * speed, heartRateBpm: hr + (i % 2) },
  }));
}

function saved(day: number, speed: number, hr = 150, effortRating: number | null = 10): SavedWorkout {
  const startedAt = START + day * DAY;
  return {
    id: `w${day}`,
    version: 1,
    startedAt,
    endedAt: startedAt + 600_000,
    metrics: { elapsedSeconds: 600 },
    samples: samples(startedAt, speed, hr),
    pauses: [],
    heartRateSource: 'strap',
    sportType: 'Rowing',
    effortRating,
  };
}

const training = () => useTrainingStore.getState();
const save = (workout: SavedWorkout) =>
  useWorkoutStore.setState((s) => ({ savedWorkouts: [...s.savedWorkouts, workout] }));

beforeEach(async () => {
  jest.spyOn(Date, 'now').mockReturnValue(START + 30 * DAY);
  useWorkoutStore.setState({ savedWorkouts: [] });
  useTrainingStore.setState(useTrainingStore.getInitialState());
  useAthleteStore.setState(useAthleteStore.getInitialState());
  await Promise.all(
    [useWorkoutStore, useTrainingStore, useAthleteStore].map((s) => s.persist.rehydrate())
  );
});

describe('trainingStore', () => {
  test('recalculates after a real workout is saved', () => {
    const workout = saved(0, 4);
    useWorkoutStore.setState({
      phase: 'finished',
      sessionSaved: false,
      lastSavedSummary: workout,
      recording: { startedAt: workout.startedAt, pauses: [], heartRateSource: 'strap' },
    });
    useWorkoutStore.getState().saveWorkout({ sportType: 'Rowing', effortRating: 10 });
    expect(training().efforts).toHaveLength(1);
    expect(training().asking.Rowing).toMatchObject({ reason: 'first' });
  });

  test('keeps bands and undo across a restart, and does not count workouts twice', async () => {
    save(saved(0, 4));
    training().accept('Rowing');
    save(saved(1, 4.08));
    const { bands, efforts } = training();
    const stored = mockMemory.get('paddleerg-training')!;
    expect(stored).not.toContain('samples');

    useTrainingStore.setState(useTrainingStore.getInitialState());
    mockMemory.set('paddleerg-training', stored);
    await useTrainingStore.persist.rehydrate();
    expect(training().bands).toEqual(bands);
    expect(training().efforts).toEqual(efforts);

    training().undo('Rowing');
    expect(training().bands.Rowing!.value).toBeGreaterThan(bands.Rowing!.value);
    save(saved(2, 3, 150, 2));
    expect(training().applied.Rowing).toBeUndefined();
  });

  test('a max heart rate set by hand stays, and the measured one is used once it is cleared', () => {
    const { setHrZones, hrZones } = useAthleteStore.getState();
    setHrZones({ ...hrZones, maxHr: 180 });
    save(saved(0, 3, 187, null));
    expect(training().bands.maxHr).toBeUndefined();
    expect(useAthleteStore.getState().hrZones.maxHr).toBe(180);

    setHrZones({ ...hrZones, maxHr: null });
    save(saved(1, 3, 150, null));
    expect(training().bands.maxHr?.value).toBe(187);
  });

  test('an inflated session total and average pace do not affect the bands', () => {
    const inflated = saved(0, 3.36);
    inflated.metrics = { elapsedSeconds: 600, distanceMeters: 12_815, averagePaceSecondsPer500m: 23 };
    save(inflated);
    expect(training().efforts[0].bestSpeed[600]).toBeCloseTo(3.36);
    expect(training().asking.Rowing?.next.value).toBeCloseTo(500 / (3.36 / (1 + 40 / 600)));
  });

  test('a workout from an older version keeps its paused metres out of best efforts', () => {
    const start = START;
    const old = samples(start, 3, 150).map((s, i) =>
      i > 300
        ? { t: s.t + 60_000, metrics: { ...s.metrics, distanceMeters: s.metrics.distanceMeters! + 180 } }
        : s
    );
    // Older versions moved startedAt forward by the pause and kept the metres in the total.
    save(
      readSavedWorkout(
        {
          startedAt: start + 60_000,
          endedAt: start + 660_000,
          metrics: { elapsedSeconds: 600, distanceMeters: 1980 },
          samples: old,
        },
        0
      )
    );
    const { bestSpeed } = training().efforts[0];
    expect(bestSpeed[600]).toBeLessThanOrEqual(3);
    expect(bestSpeed[600]).toBeGreaterThan(2.97);
  });

  test('declining and dismissing are remembered', () => {
    save(saved(0, 4));
    training().decline('Rowing');
    expect(training().asking).toEqual({});
    save(saved(1, 3, 186, null));
    training().dismissNote('maxHr');
    expect(training().applied.maxHr?.seen).toBe(true);
    training().dismissTest();
    expect(training().testDismissedAt).toBe(Date.now());
  });

  test('keeps the bands of each user apart, and gives device bands to whoever adds them', () => {
    save(saved(0, 4));
    training().accept('Rowing');
    const device = training().bands.Rowing;

    training().switchTo('ann');
    expect(training()).toMatchObject({ efforts: [], bands: {} });
    training().adoptDeviceBands('ann', new Set(['w0']));
    expect(training().bands.Rowing).toEqual(device);

    training().switchTo('ben');
    expect(training()).toMatchObject({ efforts: [], bands: {} });
    training().adoptDeviceBands('ben', new Set());
    expect(training().efforts).toEqual([]);

    training().addWorkouts([saved(1, 3)], 'ann');
    expect(training().efforts).toEqual([]);
    training().switchTo('ann');
    expect(training().efforts.map((e) => e.id)).toEqual(['w0', 'w1']);
    training().switchTo(null);
    expect(training().efforts).toEqual([]);
  });

  test('a deleted workout no longer counts', () => {
    save(saved(0, 4));
    training().accept('Rowing');
    const first = training().bands.Rowing;
    save(saved(1, 4.08));
    expect(training().bands.Rowing).not.toEqual(first);

    training().removeWorkouts(['w1']);
    expect(training().bands.Rowing).toEqual(first);
    training().removeWorkouts(['w0']);
    expect(training()).toMatchObject({ efforts: [], bands: {}, asking: {} });
  });

  test('records efforts for the current owner when no owner is passed', () => {
    training().addEfforts([]);
    save(saved(0, 4));
    expect(training().efforts.map((e) => e.id)).toEqual(['w0']);
    training().addWorkouts([saved(0, 4), saved(1, 3.8)]);
    expect(training().efforts.map((e) => e.id)).toEqual(['w0', 'w1']);
  });

  test('deleting asks again only when the answer changes', () => {
    save(saved(0, 4));
    save(saved(1, 3.5));
    const question = training().asking.Rowing;
    training().removeWorkouts(['w1']);
    expect(training().asking.Rowing?.next.value).toBe(question?.next.value);
    training().accept('Rowing');
    save(saved(2, 3.5));
    training().removeWorkouts(['w2']);
    expect(training().bands.Rowing?.value).toBe(question?.next.value);
    expect(training().asking).toEqual({});
  });
});
