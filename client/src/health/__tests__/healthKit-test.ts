import { Platform } from 'react-native';
import {
  healthDataAvailable,
  readSyncedHealthSnapshot,
  requestHealthReadAccess,
  requestWatchSessionAccess,
  setHealthKitLoaderForTests,
} from '@/src/health/healthKit';

const mockMemory = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockMemory.get(key) ?? null,
    setItem: async (key: string, value: string) => void mockMemory.set(key, value),
    removeItem: async (key: string) => void mockMemory.delete(key),
  },
}));

describe('HealthKit availability guards', () => {
  const { OS } = Platform;

  afterEach(() => {
    Platform.OS = OS;
    setHealthKitLoaderForTests(null);
    mockMemory.clear();
  });

  test('does not query HealthKit when data is unavailable', async () => {
    Platform.OS = 'ios';
    const query = jest.fn();
    setHealthKitLoaderForTests(async () => ({
      isHealthDataAvailable: () => false,
      requestAuthorization: query,
      queryQuantitySamples: query,
      queryQuantitySamplesWithAnchor: query,
      queryWorkoutSamples: query,
    }));
    await expect(healthDataAvailable()).resolves.toBe(false);
    await expect(requestHealthReadAccess()).resolves.toBe(false);
    await expect(readSyncedHealthSnapshot()).resolves.toMatchObject({ available: false, heartRate: [] });
    expect(query).not.toHaveBeenCalled();
  });

  test('reads already-synced samples only after availability and authorization', async () => {
    Platform.OS = 'ios';
    setHealthKitLoaderForTests(async () => ({
      isHealthDataAvailable: () => true,
      requestAuthorization: async () => true,
      queryQuantitySamples: async () => [],
      queryQuantitySamplesWithAnchor: async () => ({
        samples: [{ quantity: 132, startDate: '2026-01-01T12:00:00.000Z', endDate: '2026-01-01T12:00:05.000Z' }],
        newAnchor: 'next',
      }),
      queryWorkoutSamples: async () => [
        {
          uuid: 'w1',
          workoutActivityType: 'paddleSports',
          startDate: '2026-01-01T12:00:00.000Z',
          endDate: '2026-01-01T12:30:00.000Z',
          duration: { quantity: 1800 },
        },
      ],
    }));
    const snapshot = await readSyncedHealthSnapshot();
    expect(snapshot.available).toBe(true);
    expect(snapshot.heartRate[0]?.bpm).toBe(132);
    expect(snapshot.workouts[0]?.id).toBe('w1');
    expect(mockMemory.get('paddleerg-health-hr-anchor')).toBe('next');
  });

  test('reads paddle distance and speed on iOS 18 and requests Watch session access', async () => {
    Platform.OS = 'ios';
    const original = Platform.Version;
    Object.defineProperty(Platform, 'Version', { configurable: true, value: '18.0' });
    const query = jest.fn(async (identifier: string) =>
      identifier.includes('Distance') ? [{ quantity: 1200, startDate: 'a', endDate: 'b' }] : [{ quantity: 2.4, startDate: 'a', endDate: 'b' }]
    );
    setHealthKitLoaderForTests(async () => ({
      isHealthDataAvailable: () => true,
      requestAuthorization: async () => true,
      queryQuantitySamples: query,
      queryQuantitySamplesWithAnchor: async () => ({ samples: [], newAnchor: '' }),
      queryWorkoutSamples: async () => [],
    }));
    await expect(requestWatchSessionAccess()).resolves.toBe(true);
    const snapshot = await readSyncedHealthSnapshot();
    expect(snapshot.paddleDistanceMeters).toBe(1200);
    expect(snapshot.paddleSpeedMps).toBe(2.4);
    Object.defineProperty(Platform, 'Version', { configurable: true, value: original });
  });
});
