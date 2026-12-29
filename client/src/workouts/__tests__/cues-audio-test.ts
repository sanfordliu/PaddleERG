import { Platform } from 'react-native';
import { playCue, primeCues, resumeCues } from '@/src/workouts/cues';

class FakeAudio {
  state = 'running';
  currentTime = 0;
  destination = {};
  resume = async () => {
    this.state = 'running';
  };
  createOscillator() {
    return {
      type: 'triangle',
      frequency: { value: 0 },
      connect: () => ({ connect: () => undefined }),
      start: () => undefined,
      stop: () => undefined,
    };
  }
  createGain() {
    return {
      gain: {
        setValueAtTime: () => undefined,
        linearRampToValueAtTime: () => undefined,
      },
      connect: () => ({ connect: () => undefined }),
    };
  }
}

test('web cues prime, resume, and play tones', () => {
  const { OS } = Platform;
  const original = (globalThis as { AudioContext?: unknown }).AudioContext;
  Platform.OS = 'web';
  (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudio;
  try {
    primeCues();
    playCue('rest');
    playCue('finish');
    resumeCues();
  } finally {
    Platform.OS = OS;
    (globalThis as { AudioContext?: unknown }).AudioContext = original;
  }
});
