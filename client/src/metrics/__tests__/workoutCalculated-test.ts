import { defaultHrZonesConfig } from '@/src/metrics/bands';
import {
  sessionLoad,
  summarizeCalculated,
  timeInBand,
} from '@/src/metrics/workoutCalculated';
import type { WorkoutSample } from '@/src/ble/types';

const START = Date.parse('2026-06-01T12:00:00Z');

function samples(seconds: number, speed: number, hr: number): WorkoutSample[] {
  return Array.from({ length: seconds + 1 }, (_, i) => ({
    t: START + i * 1000,
    metrics: { elapsedSeconds: i, distanceMeters: i * speed, heartRateBpm: hr },
  }));
}

const bands = {
  maxHrBpm: 180,
  thresholdPaceSecondsPer500m: 125,
  hrZones: defaultHrZonesConfig(),
};

describe('time in band', () => {
  test('counts heart-rate zones and pace bands from the workout bands', () => {
    // 180 bpm max, zone 3 starts at 70%. 4 m/s is threshold at 125 s / 500 m.
    const counted = timeInBand(samples(10, 4, 140), [], bands);
    expect(counted.heartRate.zone3).toBe(10);
    expect(counted.pace.threshold).toBe(10);
    expect(counted.heartRate.unknown).toBe(0);
  });

  test('marks seconds with no usable band as unknown', () => {
    const counted = timeInBand(samples(5, 4, 140), [], null);
    expect(counted.heartRate.unknown).toBe(5);
    expect(counted.pace.unknown).toBe(5);
  });

  test('sorts slower, easier and harder paces, and a low heart rate', () => {
    expect(timeInBand(samples(3, 2, 80), [], bands).pace.below).toBe(3);
    expect(timeInBand(samples(3, 3.4, 80), [], bands).pace.easy).toBe(3);
    expect(timeInBand(samples(3, 3.7, 80), [], bands).pace.steady).toBe(3);
    expect(timeInBand(samples(3, 4.2, 170), [], bands).pace.hard).toBe(3);
    expect(timeInBand(samples(3, 5, 170), [], bands).pace.above).toBe(3);
    expect(timeInBand(samples(3, 4, 80), [], bands).heartRate.below).toBe(3);
    expect(timeInBand(samples(3, 4, 170), [], bands).heartRate.zone5).toBe(3);
  });
});

describe('session load', () => {
  test('uses the effort rating when the athlete gave one', () => {
    expect(sessionLoad(600, 7, 140, 180)).toEqual({ value: 70, method: 'effort' });
  });

  test('falls back to heart rate, then to duration', () => {
    expect(sessionLoad(600, null, 144, 180)).toEqual({ value: 80, method: 'heartRate' });
    expect(sessionLoad(600, null, null, 180)).toEqual({ value: 10, method: 'duration' });
  });
});

test('stores best efforts with the band time and load', () => {
  const calculated = summarizeCalculated({
    id: 'workout-1',
    sportType: 'Rowing',
    endedAt: START + 10_000,
    effortRating: 7,
    samples: samples(10, 4, 140),
    pauses: [],
    bands,
    activeSeconds: 10,
    averageHeartRateBpm: 140,
  });
  expect(calculated.version).toBe(2);
  expect(calculated.effort.bestSpeed[60]).toBeUndefined();
  expect(calculated.sessionLoad.method).toBe('effort');
  expect(calculated.timeInBand.pace.threshold).toBe(10);
});
