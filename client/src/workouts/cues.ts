import { Platform } from 'react-native';
import type { WorkoutPhase } from '@/src/store/workoutSession';
import { runSteps, type IntervalRun } from './core/engine';
import { cuePlaybackPath, playNativeCue, primeNativeCues, resumeNativeCues } from './nativeCues';

export type Cue = 'countdown' | 'paddle' | 'rest' | 'finish';

interface CueState {
  phase: WorkoutPhase;
  leadIn: { secondsLeft: number } | null;
  intervalRun: IntervalRun | null;
  countdown: number | null;
}

/** Sound for a change of workout state, if it should make one. */
export function cueFor(state: CueState, previous: CueState): Cue | null {
  const { leadIn, intervalRun: run } = state;
  if (leadIn) return leadIn.secondsLeft !== previous.leadIn?.secondsLeft ? 'countdown' : null;
  if (!run) return null;

  const started = previous.leadIn != null && state.phase === 'active';
  const before = previous.intervalRun;
  if (started || (before && run.index !== before.index)) {
    return run.done ? 'finish' : runSteps(run)[run.index].kind;
  }
  return state.countdown != null && state.countdown !== previous.countdown ? 'countdown' : null;
}

/** [frequency in Hz, start in seconds, length in seconds] */
const TONES: Record<Cue, [number, number, number][]> = {
  countdown: [[880, 0, 0.13]],
  paddle: [[1320, 0, 0.6]],
  rest: [
    [660, 0, 0.22],
    [440, 0.24, 0.45],
  ],
  finish: [
    [660, 0, 0.18],
    [880, 0.2, 0.18],
    [1320, 0.4, 0.7],
  ],
};
const VOLUME = 0.7;

let context: AudioContext | null = null;

/**
 * Browsers only allow sound after a press, so call this from the handler of
 * the button that starts or resumes a workout.
 */
export function primeCues() {
  if (cuePlaybackPath(Platform.OS) === 'native') {
    primeNativeCues();
    return;
  }
  if (typeof AudioContext === 'undefined') return;
  context ??= new AudioContext();
  resumeCues();
}

/** Restarts audio that the browser stopped, for example while the tab was hidden. */
export function resumeCues() {
  if (cuePlaybackPath(Platform.OS) === 'native') {
    resumeNativeCues();
    return;
  }
  if (context && context.state !== 'running') void context.resume().catch(() => {});
}

export function playCue(cue: Cue) {
  if (cuePlaybackPath(Platform.OS) === 'native') {
    playNativeCue(cue);
    return;
  }
  if (!context) return;
  if (context.state !== 'running') {
    // A late beep would mark the wrong moment, so only get ready for the next one.
    resumeCues();
    return;
  }
  for (const [frequency, start, length] of TONES[cue]) {
    const from = context.currentTime + start;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'triangle';
    oscillator.frequency.value = frequency;
    // Short ramps avoid clicks.
    gain.gain.setValueAtTime(0, from);
    gain.gain.linearRampToValueAtTime(VOLUME, from + 0.01);
    gain.gain.setValueAtTime(VOLUME, from + length - 0.04);
    gain.gain.linearRampToValueAtTime(0, from + length);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(from);
    oscillator.stop(from + length);
  }
}
