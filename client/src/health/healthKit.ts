import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

export interface SyncedHeartRateSample {
  bpm: number;
  startDate: string;
  endDate: string;
}

export interface SyncedWorkoutSample {
  id: string;
  activityType: string;
  startDate: string;
  endDate: string;
  durationSeconds: number | null;
  energyKcal: number | null;
  distanceMeters: number | null;
}

export interface SyncedHealthSnapshot {
  available: boolean;
  authorized: boolean;
  heartRate: SyncedHeartRateSample[];
  workouts: SyncedWorkoutSample[];
  paddleDistanceMeters: number | null;
  paddleSpeedMps: number | null;
}

type HealthKitModule = {
  isHealthDataAvailable: () => boolean;
  requestAuthorization: (toRequest: { toRead?: string[]; toShare?: string[] }) => Promise<boolean>;
  queryQuantitySamples: (
    identifier: string,
    options: { limit: number; unit?: string; ascending?: boolean }
  ) => Promise<readonly { quantity: number; startDate: Date | string; endDate: Date | string }[]>;
  queryQuantitySamplesWithAnchor: (
    identifier: string,
    options: { limit: number; unit?: string; anchor?: string }
  ) => Promise<{
    samples: readonly { quantity: number; startDate: Date | string; endDate: Date | string }[];
    newAnchor: string;
  }>;
  queryWorkoutSamples: (options: {
    limit: number;
  }) => Promise<
    readonly {
      uuid?: string;
      workoutActivityType?: string | number;
      startDate: Date | string;
      endDate: Date | string;
      duration?: { quantity?: number };
      totalEnergyBurned?: { quantity?: number };
      totalDistance?: { quantity?: number };
      toJSON?: () => Record<string, unknown>;
      dispose?: () => void;
    }[]
  >;
};

const ANCHOR_HR = 'paddleerg-health-hr-anchor';
const ANCHOR_ENERGY = 'paddleerg-health-energy-anchor';
const READ_TYPES = [
  'HKQuantityTypeIdentifierHeartRate',
  'HKWorkoutTypeIdentifier',
  'HKQuantityTypeIdentifierActiveEnergyBurned',
];

let loader: () => Promise<HealthKitModule | null> = defaultLoader;

async function defaultLoader(): Promise<HealthKitModule | null> {
  if (Platform.OS !== 'ios') return null;
  try {
    return (await import('@kingstinct/react-native-healthkit')) as unknown as HealthKitModule;
  } catch {
    return null;
  }
}

export function setHealthKitLoaderForTests(next: (() => Promise<HealthKitModule | null>) | null) {
  loader = next ?? defaultLoader;
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** HealthKit is absent on web, Mac Catalyst, and older iPad. Call this before any other HealthKit use. */
export async function healthDataAvailable(): Promise<boolean> {
  if (Platform.OS !== 'ios') return false;
  const hk = await loader();
  if (!hk) return false;
  return hk.isHealthDataAvailable();
}

export function paddleMetricsSupported(
  os: string = Platform.OS,
  version: string | number = Platform.Version
): boolean {
  if (os !== 'ios') return false;
  const major = typeof version === 'number' ? version : Number.parseInt(String(version), 10);
  return Number.isFinite(major) && major >= 18;
}

async function requireAvailable(): Promise<HealthKitModule | null> {
  if (!(await healthDataAvailable())) return null;
  return loader();
}

/** iPhone Watch sessions need HealthKit so startWatchApp can launch the companion. */
export async function requestWatchSessionAccess(): Promise<boolean> {
  const hk = await requireAvailable();
  if (!hk) return false;
  return hk.requestAuthorization({
    toRead: ['HKQuantityTypeIdentifierHeartRate', 'HKWorkoutTypeIdentifier'],
    toShare: ['HKWorkoutTypeIdentifier'],
  });
}

export async function requestHealthReadAccess(): Promise<boolean> {
  const hk = await requireAvailable();
  if (!hk) return false;
  const toRead = [...READ_TYPES];
  if (paddleMetricsSupported()) {
    toRead.push(
      'HKQuantityTypeIdentifierDistancePaddleSports',
      'HKQuantityTypeIdentifierPaddleSportsSpeed'
    );
  }
  return hk.requestAuthorization({ toRead });
}

export async function readSyncedHealthSnapshot(): Promise<SyncedHealthSnapshot> {
  const empty: SyncedHealthSnapshot = {
    available: false,
    authorized: false,
    heartRate: [],
    workouts: [],
    paddleDistanceMeters: null,
    paddleSpeedMps: null,
  };
  const hk = await requireAvailable();
  if (!hk) return empty;

  const authorized = await requestHealthReadAccess();
  const hrAnchor = (await AsyncStorage.getItem(ANCHOR_HR)) ?? undefined;
  const hr = await hk.queryQuantitySamplesWithAnchor('HKQuantityTypeIdentifierHeartRate', {
    limit: 40,
    unit: 'count/min',
    anchor: hrAnchor,
  });
  if (hr.newAnchor) await AsyncStorage.setItem(ANCHOR_HR, hr.newAnchor);

  await hk.queryQuantitySamplesWithAnchor('HKQuantityTypeIdentifierActiveEnergyBurned', {
    limit: 20,
    unit: 'kcal',
    anchor: (await AsyncStorage.getItem(ANCHOR_ENERGY)) ?? undefined,
  }).then(async (energy) => {
    if (energy.newAnchor) await AsyncStorage.setItem(ANCHOR_ENERGY, energy.newAnchor);
  });

  const workouts = await hk.queryWorkoutSamples({ limit: 12 });
  let paddleDistanceMeters: number | null = null;
  let paddleSpeedMps: number | null = null;
  if (paddleMetricsSupported()) {
    const distance = await hk.queryQuantitySamples('HKQuantityTypeIdentifierDistancePaddleSports', {
      limit: 1,
      unit: 'm',
      ascending: false,
    });
    const speed = await hk.queryQuantitySamples('HKQuantityTypeIdentifierPaddleSportsSpeed', {
      limit: 1,
      unit: 'm/s',
      ascending: false,
    });
    paddleDistanceMeters = distance[0]?.quantity ?? null;
    paddleSpeedMps = speed[0]?.quantity ?? null;
  }

  return {
    available: true,
    authorized,
    heartRate: hr.samples.map((sample) => ({
      bpm: sample.quantity,
      startDate: iso(sample.startDate),
      endDate: iso(sample.endDate),
    })),
    workouts: workouts.map((workout, index) => {
      const json = workout.toJSON?.() ?? {};
      workout.dispose?.();
      return {
        id: String(workout.uuid ?? json.uuid ?? index),
        activityType: String(workout.workoutActivityType ?? json.workoutActivityType ?? 'workout'),
        startDate: iso(workout.startDate),
        endDate: iso(workout.endDate),
        durationSeconds: workout.duration?.quantity ?? null,
        energyKcal: workout.totalEnergyBurned?.quantity ?? null,
        distanceMeters: workout.totalDistance?.quantity ?? null,
      };
    }),
    paddleDistanceMeters,
    paddleSpeedMps,
  };
}
