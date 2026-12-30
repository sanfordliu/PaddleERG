import { Platform } from 'react-native';
import { playCue, primeCues, resumeCues } from '@/src/workouts/cues';
import { cuePlaybackPath } from '@/src/workouts/nativeCues';

test('native cue playback uses the bundled player', () => {
  const { OS } = Platform;
  Platform.OS = 'ios';
  try {
    expect(cuePlaybackPath(Platform.OS)).toBe('native');
    primeCues();
    playCue('countdown');
    playCue('paddle');
    playCue('rest');
    playCue('finish');
    resumeCues();
  } finally {
    Platform.OS = OS;
  }
});
