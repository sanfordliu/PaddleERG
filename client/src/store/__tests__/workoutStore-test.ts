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
  useWorkoutStore.getState().clearWorkout();
  useWorkoutStore.setState({
    connection: 'disconnected',
    device: null,
    hrConnection: 'disconnected',
    hrDevice: null,
    hrBpm: null,
    error: null,
    gattServices: [],
    notificationLog: [],
  });
}

describe('workoutStore pause / resume / stop', () => {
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

  test('stopWorkout ends the session and clearSaved resets it', () => {
    useWorkoutStore.getState().startWorkout();
    jest.advanceTimersByTime(2000);
    useWorkoutStore.setState((state) => ({
      metrics: { ...state.metrics, distanceMeters: 90, strokeCount: 12 },
      samples: [{ t: Date.now(), metrics: { distanceMeters: 90 } }],
    }));

    useWorkoutStore.getState().stopWorkout();
    const stopped = useWorkoutStore.getState();
    expect(stopped.phase).toBe('finished');
    expect(stopped.lastSavedSummary).not.toBeNull();
    expect(stopped.lastSavedSummary?.metrics.elapsedSeconds).toBe(2);
    expect(stopped.lastSavedSummary?.metrics.distanceMeters).toBe(90);
    expect(stopped.samples).toHaveLength(1);

    useWorkoutStore.getState().clearSaved();
    const reset = useWorkoutStore.getState();
    expect(reset.phase).toBe('idle');
    expect(reset.startedAt).toBeNull();
    expect(reset.samples).toEqual([]);
    expect(reset.lastSavedSummary).toBeNull();
    expect(reset.metrics.distanceMeters).toBeUndefined();
    expect(reset.metrics.strokeCount).toBeUndefined();
    expect(reset.metrics.elapsedSeconds).toBeUndefined();
  });

  test('pauseWorkout is a no-op unless a workout is active', () => {
    useWorkoutStore.getState().pauseWorkout();
    expect(useWorkoutStore.getState().phase).toBe('idle');

    useWorkoutStore.getState().startWorkout();
    useWorkoutStore.getState().pauseWorkout();
    useWorkoutStore.getState().pauseWorkout();
    expect(useWorkoutStore.getState().phase).toBe('paused');
  });

  test('stopWorkout from paused keeps frozen elapsed and recorded data', () => {
    useWorkoutStore.getState().startWorkout();
    jest.advanceTimersByTime(5000);
    useWorkoutStore.setState((state) => ({
      metrics: { ...state.metrics, distanceMeters: 400, strokeCount: 55 },
      samples: [{ t: Date.now(), metrics: { distanceMeters: 400 } }],
    }));
    useWorkoutStore.getState().pauseWorkout();
    jest.advanceTimersByTime(10_000);

    useWorkoutStore.getState().stopWorkout();
    const stopped = useWorkoutStore.getState();
    expect(stopped.phase).toBe('finished');
    expect(stopped.lastSavedSummary?.metrics.elapsedSeconds).toBe(5);
    expect(stopped.lastSavedSummary?.metrics.distanceMeters).toBe(400);
    expect(stopped.lastSavedSummary?.samples).toHaveLength(1);
  });
});
