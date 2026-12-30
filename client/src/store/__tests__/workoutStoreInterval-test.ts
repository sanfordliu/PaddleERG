import type { NotificationEvent } from '@/src/ble/types';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { manual, meters, paddle, rest, seconds, workout } from '@/src/workouts/core/__tests__/fixtures';

const mockMemory = new Map<string, string>();
const mockErg: {
  notify?: (event: NotificationEvent) => void;
  drop?: (() => void) | null;
  reconnect?: (device: { id: string; name: string }) => void;
} = {};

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

jest.mock('@/src/ble/adapter', () => {
  const device = { id: 'erg', name: 'Test erg' };
  const adapter = {
    isAvailable: () => true,
    requestFtmsDevice: async () => device,
    startAutoReconnect: (cb: (d: typeof device) => void) => {
      mockErg.reconnect = cb;
    },
    stopAutoReconnect: () => {},
    hasLiveDevice: () => true,
    getRememberedDeviceInfo: () => device,
    disconnect: async () => {},
    discover: async () => [],
    startNotifications: async (cb: (e: NotificationEvent) => void) => {
      mockErg.notify = cb;
    },
    setConnectionLostHandler: (cb: (() => void) | null) => {
      mockErg.drop = cb;
    },
  };
  return { getBleAdapter: () => adapter, getHrBleAdapter: () => adapter };
});

/** FTMS Rower Data with stroke rate, stroke count, distance, pace, power and heart rate. */
function reading(distance: number, heartRate = 140) {
  const view = new DataView(new ArrayBuffer(13));
  view.setUint16(0, 0x04 | 0x08 | 0x20 | 0x200, true);
  view.setUint8(2, 80);
  view.setUint16(3, Math.floor(distance / 3), true);
  view.setUint16(5, distance & 0xffff, true);
  view.setUint8(7, distance >> 16);
  view.setUint16(8, 150, true);
  view.setInt16(10, 100, true);
  view.setUint8(12, heartRate);
  mockErg.notify!({
    characteristicUuid: '00002ad1-0000-1000-8000-00805f9b34fb',
    value: new Uint8Array(view.buffer),
  });
}

const store = () => useWorkoutStore.getState();
let odometer = 0;

/** Paddle for some seconds at a speed, with one erg reading a second. */
function paddleFor(secs: number, metersPerSecond = 3) {
  for (let i = 0; i < secs; i++) {
    jest.advanceTimersByTime(1000);
    odometer += metersPerSecond;
    reading(odometer);
  }
}

const settle = () => jest.advanceTimersByTimeAsync(0);

async function connect() {
  await store().chooseFtmsDevice();
}

function start(w: Parameters<ReturnType<typeof store>['startStructuredWorkout']>[0]) {
  store().startStructuredWorkout(w);
  jest.advanceTimersByTime(3000);
}

beforeEach(async () => {
  jest.useFakeTimers();
  jest.setSystemTime(Date.parse('2026-01-01T12:00:00.000Z'));
  mockMemory.clear();
  odometer = 1200;
  await store().disconnect();
  useWorkoutStore.setState({ savedWorkouts: [] });
  await connect();
});

afterEach(async () => {
  await store().disconnect();
  jest.useRealTimers();
});

describe('free paddling totals', () => {
  test('leave out metres from before Start and while paused', () => {
    paddleFor(5);
    expect(store().metrics.distanceMeters).toBe(1215);
    store().startWorkout();
    paddleFor(10);
    expect(store().metrics.distanceMeters).toBe(30);

    store().pauseWorkout();
    paddleFor(20);
    expect(store().metrics.distanceMeters).toBe(30);
    expect(store().metrics.elapsedSeconds).toBe(10);

    store().resumeWorkout();
    paddleFor(10);
    store().finishWorkout();
    paddleFor(5);
    expect(store().metrics.distanceMeters).toBe(60);
    expect(store().lastSavedSummary?.metrics).toMatchObject({
      distanceMeters: 60,
      elapsedSeconds: 20,
    });
    expect(store().lastSavedSummary?.metrics.averagePaceSecondsPer500m).toBeCloseTo(166.7, 1);
    expect(store().lastSavedSummary?.structured).toBeUndefined();
  });

  test('leave out metres paddled while the erg was disconnected', async () => {
    paddleFor(1);
    store().startWorkout();
    paddleFor(10);
    mockErg.drop!();
    expect(store().phase).toBe('paused');
    store().resumeWorkout();
    expect(store().phase).toBe('active');
    store().pauseWorkout();
    odometer += 400;
    mockErg.reconnect!({ id: 'erg', name: 'Test erg' });
    await settle();
    expect(store().connection).toBe('connected');
    store().resumeWorkout();
    paddleFor(1);
    paddleFor(5);
    expect(store().metrics.distanceMeters).toBe(45);
  });
});

describe('structured workouts', () => {
  const intervals = workout([{ repeat: 2, steps: [paddle(seconds(10)), rest(seconds(5))] }]);

  test('count down, then run every step and open the summary', () => {
    paddleFor(3);
    store().startStructuredWorkout(intervals);
    expect(store().leadIn?.secondsLeft).toBe(3);
    paddleFor(2);
    expect(store().leadIn?.secondsLeft).toBe(1);
    expect(store().phase).toBe('idle');
    jest.advanceTimersByTime(1000);
    expect(store()).toMatchObject({ phase: 'active', leadIn: null });

    paddleFor(12);
    expect(store().intervalRun?.index).toBe(1);
    paddleFor(13);
    const done = store();
    expect(done.phase).toBe('finished');
    const structured = done.lastSavedSummary!.structured!;
    expect(structured.workout).toEqual(intervals);
    expect(structured.steps).toHaveLength(3);
    expect(structured.steps.map((s) => [s.kind, s.outcome, s.seconds])).toEqual([
      ['paddle', 'completed', 10],
      ['rest', 'completed', 5],
      ['paddle', 'completed', 10],
    ]);
    expect(structured.steps[0]).toMatchObject({ averageHeartRateBpm: 140, maxHeartRateBpm: 140 });

    store().saveWorkout({ sportType: 'Kayaking', effortRating: null });
    expect(store().savedWorkouts[0].structured?.steps).toHaveLength(3);
  });

  test('lead-in can be cancelled and stops if the erg drops', () => {
    store().startStructuredWorkout(intervals);
    store().cancelLeadIn();
    jest.advanceTimersByTime(5000);
    expect(store()).toMatchObject({ phase: 'idle', leadIn: null });

    store().startStructuredWorkout(intervals);
    mockErg.drop!();
    jest.advanceTimersByTime(5000);
    expect(store()).toMatchObject({ phase: 'idle', leadIn: null });
  });

  test('pausing holds the step', () => {
    paddleFor(1);
    start(workout([{ repeat: 1, steps: [paddle(meters(60)), paddle(manual)] }]));
    paddleFor(10);
    store().pauseWorkout();
    paddleFor(60);
    expect(store().intervalRun?.index).toBe(0);
    store().resumeWorkout();
    paddleFor(9);
    expect(store().intervalRun?.index).toBe(0);
    paddleFor(1);
    expect(store().intervalRun?.index).toBe(1);
    expect(store().intervalRun?.results[0]).toMatchObject({ meters: 60, seconds: 20 });
  });

  test('shows 3-2-1 before the end of a timed step', () => {
    start(intervals);
    const seen: (number | null)[] = [];
    const stop = useWorkoutStore.subscribe((s, prev) => {
      if (s.countdown !== prev.countdown) seen.push(s.countdown);
    });
    jest.advanceTimersByTime(10_100);
    stop();
    expect(seen).toEqual([3, 2, 1, null]);
  });

  test('skips a rest, and ending the last step finishes the session', () => {
    start(workout([{ repeat: 2, steps: [paddle(seconds(10)), rest(seconds(60))] }]));
    paddleFor(12);
    store().endCurrentStep(1);
    expect(store().intervalRun?.index).toBe(2);
    store().endCurrentStep(1);
    expect(store().intervalRun?.index).toBe(2);
    paddleFor(4);
    store().endCurrentStep(2);
    expect(store().phase).toBe('finished');
    expect(store().lastSavedSummary?.structured?.steps.map((s) => s.outcome)).toEqual([
      'completed',
      'skipped',
      'skipped',
    ]);
  });

  test('finishing early records the part step, and resuming carries on from it', () => {
    start(intervals);
    paddleFor(4);
    store().pauseWorkout();
    store().finishWorkout();
    expect(store().lastSavedSummary?.structured?.steps).toMatchObject([
      { outcome: 'stopped', seconds: 4 },
    ]);
    store().resumeWorkout();
    paddleFor(7);
    expect(store().intervalRun?.results).toMatchObject([{ outcome: 'completed', seconds: 10 }]);
  });

  test('resuming after the last step carries on as free paddling', () => {
    start(workout([{ repeat: 1, steps: [paddle(seconds(5))] }]));
    paddleFor(6);
    expect(store().phase).toBe('finished');
    store().resumeWorkout();
    paddleFor(5);
    expect(store().phase).toBe('active');
    store().finishWorkout();
    expect(store().lastSavedSummary?.metrics.elapsedSeconds).toBe(10);
    expect(store().lastSavedSummary?.structured?.steps).toHaveLength(1);
  });

  test('a distance workout cannot resume until the erg reconnects', async () => {
    start(workout([{ repeat: 1, steps: [paddle(meters(60))] }]));
    paddleFor(2);
    mockErg.drop!();
    expect(store().phase).toBe('paused');
    store().resumeWorkout();
    expect(store().phase).toBe('paused');
    mockErg.reconnect!({ id: 'erg', name: 'Test erg' });
    await settle();
    expect(store().connection).toBe('connected');
    store().resumeWorkout();
    expect(store().phase).toBe('active');
  });

  test('a reload brings a running workout back paused', async () => {
    start(intervals);
    paddleFor(4);
    await settle();
    const saved = mockMemory.get('paddleerg-workout')!;
    await store().disconnect();
    await settle();
    mockMemory.set('paddleerg-workout', saved);
    jest.advanceTimersByTime(60_000);
    await useWorkoutStore.persist.rehydrate();
    await settle();
    expect(store()).toMatchObject({ phase: 'paused', intervalRun: { index: 0 } });
    expect(store().frozenElapsedMs).toBe(4000);
    await connect();
    store().resumeWorkout();
    paddleFor(7);
    expect(store().intervalRun?.results).toMatchObject([{ outcome: 'completed', seconds: 10 }]);
  });
});
