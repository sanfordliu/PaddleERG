import { useWorkoutStore } from '@/src/store/workoutStore';
import { HR_DROP_NOTICE } from '@/src/workouts/deviceReconnect';

const mockMemory = new Map<string, string>();
const ergDevice = { id: 'erg', name: 'Test erg' };
const hrDevice = { id: 'hr', name: 'Strap' };

const mockErg: {
  drop?: (() => void) | null;
  reconnect?: (device: typeof ergDevice) => void;
  live: boolean;
} = { live: false };

const mockHr: {
  notify?: (bpm: number) => void;
  drop?: (() => void) | null;
  reconnect?: (device: typeof hrDevice) => void;
  live: boolean;
  remembered: boolean;
} = { live: false, remembered: false };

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
    isAvailable: () => true,
    requestFtmsDevice: async () => {
      mockErg.live = true;
      return ergDevice;
    },
    startAutoReconnect: (cb: (device: typeof ergDevice) => void) => {
      mockErg.reconnect = cb;
    },
    stopAutoReconnect: () => {},
    hasLiveDevice: () => mockErg.live,
    getRememberedDeviceInfo: () => (mockErg.live ? ergDevice : null),
    disconnect: async () => {
      mockErg.live = false;
    },
    discover: async () => [],
    startNotifications: async () => {},
    stopNotifications: async () => {},
    getConnectedDevice: () => (mockErg.live ? ergDevice : null),
    isLinkConnected: () => mockErg.live,
    setConnectionLostHandler: (cb: (() => void) | null) => {
      mockErg.drop = cb;
    },
  }),
  getHrBleAdapter: () => ({
    isAvailable: () => true,
    requestHeartRateDevice: async () => {
      mockHr.live = true;
      mockHr.remembered = true;
      return hrDevice;
    },
    startAutoReconnect: (cb: (device: typeof hrDevice) => void) => {
      mockHr.reconnect = cb;
    },
    stopAutoReconnect: () => {},
    hasLiveDevice: () => mockHr.live,
    getRememberedDeviceInfo: () => (mockHr.remembered ? hrDevice : null),
    disconnect: async () => {
      mockHr.live = false;
      mockHr.remembered = false;
    },
    startNotifications: async (cb: (bpm: number) => void) => {
      mockHr.notify = cb;
    },
    stopNotifications: async () => {},
    getConnectedDevice: () => (mockHr.live ? hrDevice : null),
    isLinkConnected: () => mockHr.live,
    setConnectionLostHandler: (cb: (() => void) | null) => {
      mockHr.drop = cb;
    },
  }),
  isWebBluetoothSupported: () => true,
}));

const store = () => useWorkoutStore.getState();
const settle = () => jest.advanceTimersByTimeAsync(0);

beforeEach(async () => {
  jest.useFakeTimers();
  mockMemory.clear();
  mockErg.live = false;
  mockHr.live = false;
  mockHr.remembered = false;
  mockErg.drop = null;
  mockHr.drop = null;
  await store().disconnect();
  await store().disconnectHr();
  store().discardWorkout();
  useWorkoutStore.setState({ error: null, hrError: null, savedWorkouts: [] });
});

afterEach(async () => {
  await store().disconnect();
  await store().disconnectHr();
  jest.useRealTimers();
});

describe('workout device reconnect', () => {
  test('an erg drop pauses the workout and keeps that notice when the strap drops', async () => {
    await store().chooseFtmsDevice();
    await store().chooseHrDevice();
    store().startWorkout();
    mockHr.notify!(142);

    mockErg.drop!();
    expect(store().phase).toBe('paused');
    expect(store().connection).toBe('reconnecting');
    expect(store().error).toMatch(/ERG disconnected/);

    mockHr.drop!();
    expect(store().phase).toBe('paused');
    expect(store().hrConnection).toBe('reconnecting');
    expect(store().hrError).toBe(HR_DROP_NOTICE);
    expect(store().error).toMatch(/ERG disconnected/);
    expect(store().metrics.heartRateBpm).toBeUndefined();

    store().resumeWorkout();
    expect(store().phase).toBe('active');
    expect(store().hrError).toBe(HR_DROP_NOTICE);

    store().pauseWorkout();
    mockErg.reconnect!(ergDevice);
    await settle();
    expect(store().connection).toBe('connected');
    expect(store().error).toMatch(/ERG reconnected/);
    expect(store().hrError).toBe(HR_DROP_NOTICE);

    store().resumeWorkout();
    expect(store().phase).toBe('active');

    mockHr.reconnect!(hrDevice);
    await settle();
    expect(store().hrConnection).toBe('connected');
    expect(store().hrError).toBeNull();
    expect(store().phase).toBe('active');
  });

  test('a strap drop during a workout leaves the clock running and shows a notice', async () => {
    await store().chooseFtmsDevice();
    await store().chooseHrDevice();
    store().startWorkout();
    mockHr.notify!(128);

    mockHr.drop!();
    expect(store().phase).toBe('active');
    expect(store().hrError).toBe(HR_DROP_NOTICE);
    expect(store().error).toBeNull();
    expect(store().hrDevice).toEqual(hrDevice);
  });

  test('a reload leaves a remembered strap available to choose again', async () => {
    await store().chooseFtmsDevice();
    await store().chooseHrDevice();
    store().startWorkout();
    mockErg.live = false;
    mockHr.live = false;
    mockHr.remembered = true;
    useWorkoutStore.setState({
      connection: 'disconnected',
      hrConnection: 'disconnected',
      phase: 'paused',
      device: null,
      hrDevice: null,
    });

    store().beginAutoReconnect();
    expect(store().connection).toBe('disconnected');
    expect(store().hrDevice).toEqual(hrDevice);
    expect(store().hrConnection).toBe('disconnected');
  });
});
