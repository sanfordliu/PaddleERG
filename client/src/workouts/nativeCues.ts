import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import type { Cue } from './cues';

const SOURCES: Record<Cue, number> = {
  countdown: require('../../assets/sounds/countdown.wav'),
  paddle: require('../../assets/sounds/paddle.wav'),
  rest: require('../../assets/sounds/rest.wav'),
  finish: require('../../assets/sounds/finish.wav'),
};

const players: Partial<Record<Cue, AudioPlayer>> = {};
let primed = false;

function playerFor(cue: Cue): AudioPlayer {
  players[cue] ??= createAudioPlayer(SOURCES[cue]);
  return players[cue]!;
}

/** Native builds play the same workout cues from bundled WAV files. */
export function primeNativeCues() {
  if (primed) return;
  primed = true;
  void setAudioModeAsync({
    playsInSilentMode: true,
    interruptionMode: 'mixWithOthers',
    shouldPlayInBackground: false,
  }).catch(() => {});
  for (const cue of Object.keys(SOURCES) as Cue[]) playerFor(cue);
}

export function playNativeCue(cue: Cue) {
  primeNativeCues();
  const player = playerFor(cue);
  void player.seekTo(0).then(() => player.play()).catch(() => {});
}

export function resumeNativeCues() {
  // Native players do not pause with a hidden browser tab.
}

export function cuePlaybackPath(os: string): 'web' | 'native' {
  return os === 'web' ? 'web' : 'native';
}
