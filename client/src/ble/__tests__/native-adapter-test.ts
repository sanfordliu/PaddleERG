jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async () => null,
    setItem: async () => {},
    removeItem: async () => {},
  },
}));

import { Platform } from 'react-native';
import {
  bleAdapterKind,
  getBleAdapter,
  getHrBleAdapter,
  isBleConnectAvailable,
  resetBleAdaptersForTests,
} from '@/src/ble/adapter';
import { decodeBase64, encodeBase64 } from '@/src/ble/base64';
import { preferredLiveHeartRate, recordedHeartRateSource } from '@/src/health/heartRatePriority';
import { cuePlaybackPath } from '@/src/workouts/nativeCues';
import { healthDataAvailable, paddleMetricsSupported, setHealthKitLoaderForTests } from '@/src/health/healthKit';
import { liveWatchHeartRateSupported } from '@/src/health/watchCompanion';
import { columnCount } from '@/src/components/LiveMetricGrid';
import { startBlock, workoutNeedsErg } from '@/src/workouts/startRequirement';
import { paddle, seconds, meters, workout } from '@/src/workouts/core/__tests__/fixtures';

describe('native adapter selection and heart-rate priority', () => {
  const { OS } = Platform;

  afterEach(() => {
    Platform.OS = OS;
    resetBleAdaptersForTests();
    setHealthKitLoaderForTests(null);
  });

  test('web keeps the Web Bluetooth adapters and native uses ble-plx', () => {
    expect(bleAdapterKind('web')).toBe('web');
    expect(bleAdapterKind('ios')).toBe('native');
    expect(bleAdapterKind('android')).toBe('native');
    Platform.OS = 'ios';
    resetBleAdaptersForTests();
    expect(getBleAdapter().isAvailable()).toBe(true);
    expect(getHrBleAdapter().isAvailable()).toBe(true);
    expect(isBleConnectAvailable('erg')).toBe(true);
    expect(isBleConnectAvailable('hr')).toBe(true);
  });

  test('strap BPM wins over Watch and erg', () => {
    expect(
      preferredLiveHeartRate({
        strapConnected: true,
        strapBpm: 141,
        watchLive: true,
        watchBpm: 150,
        ergBpm: 120,
      })
    ).toEqual({ bpm: 141, source: 'strap' });
    expect(
      preferredLiveHeartRate({
        strapConnected: false,
        strapBpm: null,
        watchLive: true,
        watchBpm: 150,
        ergBpm: 120,
      })
    ).toEqual({ bpm: 150, source: 'watch' });
    expect(
      recordedHeartRateSource({
        strapConnected: false,
        strapBpm: null,
        watchLive: false,
        watchBpm: null,
        ergBpm: 120,
      })
    ).toBe('erg');
  });

  test('cue playback uses the native player off the web path', () => {
    expect(cuePlaybackPath('web')).toBe('web');
    expect(cuePlaybackPath('ios')).toBe('native');
  });

  test('time workouts can start with no erg, distance workouts cannot', () => {
    const time = workout([{ repeat: 1, steps: [paddle(seconds(60))] }]);
    const distance = workout([{ repeat: 1, steps: [paddle(meters(500))] }]);
    expect(workoutNeedsErg(time)).toBe(false);
    expect(workoutNeedsErg(distance)).toBe(true);
    expect(
      startBlock({
        sessionBlocked: false,
        needsErg: workoutNeedsErg(time),
        needsHr: false,
        ergConnected: false,
        hrConnected: false,
      })
    ).toBeNull();
    expect(
      startBlock({
        sessionBlocked: false,
        needsErg: workoutNeedsErg(distance),
        needsHr: false,
        ergConnected: false,
        hrConnected: false,
      })
    ).toBe('erg');
  });

  test('HealthKit fails closed off iOS and when the store is unavailable', async () => {
    Platform.OS = 'web';
    await expect(healthDataAvailable()).resolves.toBe(false);
    Platform.OS = 'ios';
    setHealthKitLoaderForTests(async () => ({
      isHealthDataAvailable: () => false,
      requestAuthorization: async () => false,
      queryQuantitySamples: async () => [],
      queryQuantitySamplesWithAnchor: async () => ({ samples: [], newAnchor: '' }),
      queryWorkoutSamples: async () => [],
    }));
    await expect(healthDataAvailable()).resolves.toBe(false);
    expect(paddleMetricsSupported('ios', 17)).toBe(false);
    expect(paddleMetricsSupported('ios', 18)).toBe(true);
    expect(liveWatchHeartRateSupported('ios', true)).toBe(false);
    expect(liveWatchHeartRateSupported('ios', false)).toBe(true);
  });

  test('base64 round-trips BLE payloads and portrait iPad uses three columns', () => {
    const bytes = Uint8Array.from([0x16, 0x01, 0x02, 0x03]);
    expect(Array.from(decodeBase64(encodeBase64(bytes)))).toEqual([0x16, 0x01, 0x02, 0x03]);
    expect(columnCount(390, 844)).toBe(2);
    expect(columnCount(768, 1024)).toBe(3);
    expect(columnCount(1024, 768)).toBe(3);
  });

  test('web adapter selection stays on Web Bluetooth', () => {
    Platform.OS = 'web';
    resetBleAdaptersForTests();
    expect(bleAdapterKind()).toBe('web');
    expect(getBleAdapter().isAvailable()).toBe(false);
  });
});
