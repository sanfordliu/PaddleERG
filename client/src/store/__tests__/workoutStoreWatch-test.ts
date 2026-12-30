jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async () => null,
    setItem: async () => {},
    removeItem: async () => {},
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
}));

const mockStop = jest.fn();
jest.mock('@/src/health/watchCompanion', () => ({
  beginWatchWorkoutIfAvailable: async (onBpm: (bpm: number) => void) => {
    onBpm(149);
    return { stop: mockStop };
  },
  pauseWatchWorkout: async () => {},
  resumeWatchWorkout: async () => {},
}));

import { useWorkoutStore } from '@/src/store/workoutStore';
import { paddle, seconds, workout } from '@/src/workouts/core/__tests__/fixtures';

describe('workoutStore Watch heart rate', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockStop.mockClear();
    useWorkoutStore.getState().discardWorkout();
    useWorkoutStore.setState({
      connection: 'disconnected',
      hrConnection: 'disconnected',
      hrBpm: null,
      watchBpm: null,
      watchLive: false,
    });
  });

  afterEach(() => {
    useWorkoutStore.getState().discardWorkout();
    jest.useRealTimers();
  });

  test('starts the Watch companion with a time workout and keeps Watch BPM without a strap', async () => {
    useWorkoutStore.getState().startStructuredWorkout(
      workout([{ repeat: 1, steps: [paddle(seconds(60))] }])
    );
    await Promise.resolve();
    expect(useWorkoutStore.getState().watchLive).toBe(true);
    expect(useWorkoutStore.getState().metrics.heartRateBpm).toBe(149);
    useWorkoutStore.getState().cancelLeadIn();
    expect(mockStop).toHaveBeenCalled();
  });

  test('disconnecting a strap falls back to live Watch BPM', async () => {
    useWorkoutStore.getState().startWorkout();
    await Promise.resolve();
    useWorkoutStore.setState({
      hrConnection: 'connected',
      hrBpm: 130,
      metrics: { heartRateBpm: 130 },
      watchLive: true,
      watchBpm: 149,
    });
    await useWorkoutStore.getState().disconnectHr();
    expect(useWorkoutStore.getState().metrics.heartRateBpm).toBe(149);
  });
});
