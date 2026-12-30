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
  beginWatchWorkoutIfAvailable,
  liveWatchHeartRateSupported,
  pauseWatchWorkout,
  resumeWatchWorkout,
} from '@/src/health/watchCompanion';

jest.mock('../../../modules/paddleerg-watch', () => ({
  isWatchCompanionAvailable: () => true,
  startWatchApp: async () => true,
  sendWatchCommand: async () => {},
  addWatchHeartRateListener: (listener: (bpm: number) => void) => {
    listener(148);
    return { remove: () => {} };
  },
  addWatchSessionListener: () => ({ remove: () => {} }),
}));

describe('Watch companion live heart rate', () => {
  const { OS } = Platform;

  afterEach(() => {
    Platform.OS = OS;
  });

  test('live Watch heart rate is an iPhone path', () => {
    expect(liveWatchHeartRateSupported('ios', false)).toBe(true);
    expect(liveWatchHeartRateSupported('ios', true)).toBe(false);
    expect(liveWatchHeartRateSupported('web', false)).toBe(false);
  });

  test('starts the Watch app on iPhone and ignores Watch BPM on iPad', async () => {
    Platform.OS = 'ios';
    Object.defineProperty(Platform, 'isPad', { configurable: true, value: false });
    const seen: number[] = [];
    const session = await beginWatchWorkoutIfAvailable((bpm) => seen.push(bpm));
    expect(session).not.toBeNull();
    expect(seen).toEqual([148]);
    await pauseWatchWorkout();
    await resumeWatchWorkout();
    session?.stop();

    Object.defineProperty(Platform, 'isPad', { configurable: true, value: true });
    await expect(beginWatchWorkoutIfAvailable(() => {})).resolves.toBeNull();
    await pauseWatchWorkout();
    await resumeWatchWorkout();
  });
});
