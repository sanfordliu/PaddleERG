import { useWorkoutStore } from '@/src/store/workoutStore';

const mockMemory = new Map<string, string>();

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockMemory.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      mockMemory.set(key, value);
    },
    removeItem: async (key: string) => {
      mockMemory.delete(key);
    },
  },
}));

jest.mock('@/src/ble/adapter', () => ({
  getBleAdapter: () => ({
    isAvailable: () => false,
    requestFtmsDevice: async () => {
      throw new Error('BLE unavailable in tests');
    },
    reconnectRememberedDevice: async () => null,
    startAutoReconnect: () => {},
    stopAutoReconnect: () => {},
    hasLiveDevice: () => false,
    hasRememberedDevice: () => false,
    getRememberedDeviceInfo: () => null,
    disconnect: async () => {},
    discover: async () => [],
    startNotifications: async () => {},
    stopNotifications: async () => {},
    getConnectedDevice: () => null,
    isLinkConnected: () => false,
    setConnectionLostHandler: () => {},
  }),
  getHrBleAdapter: () => ({
    isAvailable: () => false,
    requestHeartRateDevice: async () => {
      throw new Error('BLE unavailable in tests');
    },
    reconnectRememberedDevice: async () => null,
    startAutoReconnect: () => {},
    stopAutoReconnect: () => {},
    hasLiveDevice: () => false,
    hasRememberedDevice: () => false,
    getRememberedDeviceInfo: () => null,
    disconnect: async () => {},
    startNotifications: async () => {},
    stopNotifications: async () => {},
    getConnectedDevice: () => null,
    isLinkConnected: () => false,
    setConnectionLostHandler: () => {},
  }),
  isWebBluetoothSupported: () => false,
}));

function resetStore() {
  useWorkoutStore.getState().discardWorkout();
  useWorkoutStore.setState({
    connection: 'connected',
    device: null,
    hrConnection: 'disconnected',
    hrDevice: null,
    hrBpm: null,
    error: null,
    hrError: null,
    gattServices: [],
    notificationLog: [],
    savedWorkouts: [],
  });
}

describe('workoutStore pause / finish / save / discard', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-01-01T12:00:00.000Z'));
    mockMemory.clear();
    resetStore();
  });

  afterEach(() => {
    resetStore();
    jest.useRealTimers();
  });

  test('pauseWorkout freezes elapsed time and keeps recorded metrics and samples', () => {
    const store = useWorkoutStore.getState();
    store.startWorkout();
    jest.advanceTimersByTime(3000);
    useWorkoutStore.setState((state) => ({
      metrics: {
        ...state.metrics,
        distanceMeters: 250,
        strokeCount: 40,
      },
      samples: [{ t: Date.now(), metrics: { distanceMeters: 250, strokeCount: 40 } }],
    }));

    expect(useWorkoutStore.getState().metrics.elapsedSeconds).toBe(3);

    useWorkoutStore.getState().pauseWorkout();
    expect(useWorkoutStore.getState().phase).toBe('paused');
    expect(useWorkoutStore.getState().metrics.elapsedSeconds).toBe(3);
    expect(useWorkoutStore.getState().metrics.distanceMeters).toBe(250);
    expect(useWorkoutStore.getState().metrics.strokeCount).toBe(40);
    expect(useWorkoutStore.getState().samples).toHaveLength(1);

    jest.advanceTimersByTime(5000);
    expect(useWorkoutStore.getState().phase).toBe('paused');
    expect(useWorkoutStore.getState().metrics.elapsedSeconds).toBe(3);
    expect(useWorkoutStore.getState().metrics.distanceMeters).toBe(250);
    expect(useWorkoutStore.getState().samples).toHaveLength(1);
  });

  test('free paddle can resume while the erg is disconnected', () => {
    useWorkoutStore.getState().startWorkout();
    jest.advanceTimersByTime(4000);
    useWorkoutStore.getState().pauseWorkout();
    useWorkoutStore.setState({ connection: 'disconnected' });

    useWorkoutStore.getState().resumeWorkout();
    expect(useWorkoutStore.getState().phase).toBe('active');
    jest.advanceTimersByTime(2000);
    expect(useWorkoutStore.getState().metrics.elapsedSeconds).toBe(6);
  });

  test('resumeWorkout continues elapsed time from the paused value', () => {
    useWorkoutStore.getState().startWorkout();
    jest.advanceTimersByTime(4000);
    useWorkoutStore.setState((state) => ({
      metrics: { ...state.metrics, distanceMeters: 180, strokeCount: 22 },
    }));
    useWorkoutStore.getState().pauseWorkout();
    jest.advanceTimersByTime(8000);

    useWorkoutStore.getState().resumeWorkout();
    expect(useWorkoutStore.getState().phase).toBe('active');
    expect(useWorkoutStore.getState().metrics.elapsedSeconds).toBe(4);
    expect(useWorkoutStore.getState().metrics.distanceMeters).toBe(180);
    expect(useWorkoutStore.getState().metrics.strokeCount).toBe(22);

    jest.advanceTimersByTime(2000);
    expect(useWorkoutStore.getState().metrics.elapsedSeconds).toBe(6);
    expect(useWorkoutStore.getState().metrics.distanceMeters).toBe(180);
  });

  test('finishWorkout opens a summary without saving, sharing, or resetting', () => {
    useWorkoutStore.getState().startWorkout();
    jest.advanceTimersByTime(2000);
    useWorkoutStore.setState((state) => ({
      metrics: { ...state.metrics, distanceMeters: 90, strokeCount: 12 },
      samples: [{ t: Date.now(), metrics: { distanceMeters: 90 } }],
    }));
    useWorkoutStore.getState().pauseWorkout();

    useWorkoutStore.getState().finishWorkout();
    const finished = useWorkoutStore.getState();
    expect(finished.phase).toBe('finished');
    expect(finished.sessionSaved).toBe(false);
    expect(finished.savedWorkouts).toEqual([]);
    expect(finished.lastSavedSummary).not.toBeNull();
    expect(finished.lastSavedSummary?.metrics.elapsedSeconds).toBe(2);
    expect(finished.lastSavedSummary?.metrics.distanceMeters).toBe(90);
    expect(finished.metrics.distanceMeters).toBe(90);
    expect(finished.samples).toHaveLength(1);
  });

  test('resumeWorkout continues an unsaved finished session', () => {
    useWorkoutStore.getState().startWorkout();
    jest.advanceTimersByTime(2000);
    useWorkoutStore.setState((state) => ({
      metrics: { ...state.metrics, distanceMeters: 90 },
    }));
    useWorkoutStore.getState().pauseWorkout();
    useWorkoutStore.getState().finishWorkout();
    jest.advanceTimersByTime(5000);

    useWorkoutStore.getState().resumeWorkout();
    expect(useWorkoutStore.getState().phase).toBe('active');
    expect(useWorkoutStore.getState().metrics.elapsedSeconds).toBe(2);
    expect(useWorkoutStore.getState().metrics.distanceMeters).toBe(90);
    expect(useWorkoutStore.getState().lastSavedSummary).toBeNull();

    jest.advanceTimersByTime(1000);
    expect(useWorkoutStore.getState().metrics.elapsedSeconds).toBe(3);
  });

  test('saveWorkout stores the session on device and keeps the summary', () => {
    useWorkoutStore.getState().startWorkout();
    jest.advanceTimersByTime(2000);
    useWorkoutStore.setState((state) => ({
      metrics: { ...state.metrics, distanceMeters: 90, strokeCount: 12 },
      samples: [{ t: Date.now(), metrics: { distanceMeters: 90 } }],
    }));
    useWorkoutStore.getState().pauseWorkout();
    useWorkoutStore.getState().finishWorkout();
    useWorkoutStore.getState().saveWorkout({ sportType: 'Kayaking', effortRating: null });

    const saved = useWorkoutStore.getState();
    expect(saved.phase).toBe('finished');
    expect(saved.sessionSaved).toBe(true);
    expect(saved.savedWorkouts).toHaveLength(1);
    expect(saved.savedWorkouts[0].metrics.distanceMeters).toBe(90);
    expect(saved.metrics.distanceMeters).toBe(90);
    expect(saved.lastSavedSummary).not.toBeNull();

    useWorkoutStore.getState().resumeWorkout();
    expect(useWorkoutStore.getState().phase).toBe('finished');

    useWorkoutStore.getState().closeSavedSummary();
    const closed = useWorkoutStore.getState();
    expect(closed.phase).toBe('idle');
    expect(closed.metrics.distanceMeters).toBeUndefined();
    expect(closed.savedWorkouts).toHaveLength(1);
  });

  test('discardWorkout resets the live session and keeps saved workouts', () => {
    useWorkoutStore.getState().startWorkout();
    jest.advanceTimersByTime(2000);
    useWorkoutStore.setState((state) => ({
      metrics: { ...state.metrics, distanceMeters: 90 },
    }));
    useWorkoutStore.getState().pauseWorkout();
    useWorkoutStore.getState().finishWorkout();
    useWorkoutStore.getState().saveWorkout({ sportType: 'Kayaking', effortRating: null });
    useWorkoutStore.getState().closeSavedSummary();

    useWorkoutStore.getState().startWorkout();
    jest.advanceTimersByTime(1000);
    useWorkoutStore.setState((state) => ({
      metrics: { ...state.metrics, distanceMeters: 40 },
    }));
    useWorkoutStore.getState().pauseWorkout();
    useWorkoutStore.getState().finishWorkout();
    useWorkoutStore.getState().discardWorkout();

    const reset = useWorkoutStore.getState();
    expect(reset.phase).toBe('idle');
    expect(reset.startedAt).toBeNull();
    expect(reset.samples).toEqual([]);
    expect(reset.lastSavedSummary).toBeNull();
    expect(reset.sessionSaved).toBe(false);
    expect(reset.metrics.distanceMeters).toBeUndefined();
    expect(reset.savedWorkouts).toHaveLength(1);
  });

  test('pauseWorkout is a no-op unless a workout is active', () => {
    useWorkoutStore.getState().pauseWorkout();
    expect(useWorkoutStore.getState().phase).toBe('idle');

    useWorkoutStore.getState().startWorkout();
    useWorkoutStore.getState().pauseWorkout();
    useWorkoutStore.getState().pauseWorkout();
    expect(useWorkoutStore.getState().phase).toBe('paused');
  });

  test('finishWorkout from paused keeps frozen elapsed and recorded data', () => {
    useWorkoutStore.getState().startWorkout();
    jest.advanceTimersByTime(5000);
    useWorkoutStore.setState((state) => ({
      metrics: { ...state.metrics, distanceMeters: 400, strokeCount: 55 },
      samples: [{ t: Date.now(), metrics: { distanceMeters: 400 } }],
    }));
    useWorkoutStore.getState().pauseWorkout();
    jest.advanceTimersByTime(10_000);

    useWorkoutStore.getState().finishWorkout();
    const finished = useWorkoutStore.getState();
    expect(finished.phase).toBe('finished');
    expect(finished.lastSavedSummary?.metrics.elapsedSeconds).toBe(5);
    expect(finished.lastSavedSummary?.metrics.distanceMeters).toBe(400);
    expect(finished.lastSavedSummary?.samples).toHaveLength(1);
    expect(finished.metrics.elapsedSeconds).toBe(5);
  });
});

describe('workoutStore recorded fields', () => {
  const START = Date.parse('2026-01-01T12:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(START);
    mockMemory.clear();
    resetStore();
  });

  afterEach(() => {
    resetStore();
    jest.useRealTimers();
  });

  test('keeps the real start and end times and every pause across resumes', () => {
    const s = () => useWorkoutStore.getState();
    s().startWorkout();
    jest.advanceTimersByTime(10_000);
    s().pauseWorkout();
    jest.advanceTimersByTime(30_000);
    s().resumeWorkout();
    expect(s().phase).toBe('active');
    jest.advanceTimersByTime(5000);
    s().pauseWorkout();
    jest.advanceTimersByTime(2000);
    s().finishWorkout();
    jest.advanceTimersByTime(8000);
    s().resumeWorkout();
    jest.advanceTimersByTime(5000);
    s().pauseWorkout();
    jest.advanceTimersByTime(60_000);
    s().finishWorkout();
    s().saveWorkout({ sportType: 'Rowing', effortRating: 7 });

    const [saved] = s().savedWorkouts;
    expect(saved).toMatchObject({
      version: 2,
      sportType: 'Rowing',
      effortRating: 7,
      startedAt: START,
      endedAt: START + 60_000,
      pauses: [
        { startedAt: START + 10_000, endedAt: START + 40_000 },
        { startedAt: START + 45_000, endedAt: START + 55_000 },
      ],
    });
    expect(saved.id).toBeTruthy();
    expect(saved.metrics.elapsedSeconds).toBe(20);
    expect(s().lastSavedSummary).toBe(saved);
  });

  test('records which device supplied heart rate, and ignores zero readings', () => {
    const s = () => useWorkoutStore.getState();
    const sample = (heartRateBpm: number, strap: boolean) =>
      useWorkoutStore.setState((state) => ({
        hrConnection: strap ? 'connected' : 'disconnected',
        hrBpm: strap ? heartRateBpm : null,
        samples: [...state.samples, { t: Date.now(), metrics: { heartRateBpm } }],
      }));
    s().startWorkout();
    sample(0, false);
    expect(s().recording?.heartRateSource).toBeNull();
    sample(130, false);
    expect(s().recording?.heartRateSource).toBe('erg');
    sample(131, true);
    expect(s().recording?.heartRateSource).toBe('mixed');
    s().discardWorkout();
    s().startWorkout();
    sample(131, true);
    expect(s().recording?.heartRateSource).toBe('strap');
    s().discardWorkout();
    useWorkoutStore.setState({ hrConnection: 'disconnected', hrBpm: null });
    s().startWorkout();
    useWorkoutStore.setState((state) => ({
      watchLive: true,
      watchBpm: 142,
      samples: [...state.samples, { t: Date.now(), metrics: { heartRateBpm: 142 } }],
    }));
    expect(s().recording?.heartRateSource).toBe('watch');
  });

  test('Watch BPM is used when no strap is live, and strap BPM wins when both are live', () => {
    const s = () => useWorkoutStore.getState();
    s().startWorkout();
    s().applyWatchHeartRate(150);
    expect(s().watchBpm).toBe(150);
    expect(s().metrics.heartRateBpm).toBe(150);
    useWorkoutStore.setState({ hrConnection: 'connected', hrBpm: 141 });
    s().applyWatchHeartRate(155);
    expect(s().metrics.heartRateBpm).toBe(141);
    s().discardWorkout();
  });

  test('does not carry pauses into the next workout', () => {
    const s = () => useWorkoutStore.getState();
    s().startWorkout();
    s().pauseWorkout();
    jest.advanceTimersByTime(5000);
    s().resumeWorkout();
    s().discardWorkout();
    s().startWorkout();
    expect(s().recording).toMatchObject({
      startedAt: Date.now(),
      pauses: [],
      heartRateSource: null,
    });
  });

  test('upgrades workouts stored by an older version without losing any', async () => {
    const old = (n: number) => ({
      startedAt: START + n * 1000,
      endedAt: START + n * 1000 + 500,
      metrics: { distanceMeters: n, elapsedSeconds: 1 },
      samples: [{ t: START + n * 1000, metrics: { distanceMeters: n, elapsedSeconds: 0 } }],
    });
    const all = [1, 2, 3].map(old);
    mockMemory.set(
      'paddleerg-workout',
      JSON.stringify({
        state: { phase: 'finished', sessionSaved: true, lastSavedSummary: all[2], savedWorkouts: all },
        version: 0,
      })
    );
    await useWorkoutStore.persist.rehydrate();
    const { savedWorkouts } = useWorkoutStore.getState();
    expect(savedWorkouts.map((w) => w.metrics.distanceMeters)).toEqual([1, 2, 3]);
    expect(savedWorkouts.map((w) => w.samples)).toEqual(all.map((w) => w.samples));
    expect(savedWorkouts.every((w) => w.id && w.version === 1)).toBe(true);
  });

  test('a session left paused by an older version resumes with its pause recorded', async () => {
    mockMemory.set(
      'paddleerg-workout',
      JSON.stringify({
        state: {
          phase: 'paused',
          startedAt: START,
          metrics: { elapsedSeconds: 20 },
          samples: [],
          savedWorkouts: [],
        },
        version: 0,
      })
    );
    await useWorkoutStore.persist.rehydrate();
    jest.setSystemTime(START + 50_000);
    useWorkoutStore.getState().resumeWorkout();
    expect(useWorkoutStore.getState()).toMatchObject({
      phase: 'active',
      recording: {
        startedAt: START,
        pauses: [{ startedAt: START + 20_000, endedAt: START + 50_000 }],
      },
    });
  });
});
