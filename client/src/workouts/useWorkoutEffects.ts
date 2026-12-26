import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { isInProgress } from '@/src/store/workoutSession';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { cueFor, playCue, resumeCues } from './cues';

let holds = 0;

function onPageVisible(run: () => void): () => void {
  if (Platform.OS !== 'web') return () => {};
  const listener = () => {
    if (document.visibilityState === 'visible') run();
  };
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}

function holdScreenAwake(): () => void {
  const tag = `workout-${holds++}`;
  // Unsupported browsers and low-battery modes refuse; the workout runs either way.
  const activate = () => activateKeepAwakeAsync(tag).catch(() => {});
  let pending = activate();
  // Browsers release the lock whenever the page is hidden.
  const stopListening = onPageVisible(() => {
    pending = activate();
  });
  return () => {
    stopListening();
    void pending.then(() => deactivateKeepAwake(tag)).catch(() => {});
  };
}

/** Beeps at step changes, and keeps the screen on during a workout. */
export function useWorkoutEffects() {
  const keepAwake = useWorkoutStore((s) => isInProgress(s.phase) || s.leadIn != null);

  useEffect(() => (keepAwake ? holdScreenAwake() : undefined), [keepAwake]);

  useEffect(() => {
    const stopListening = onPageVisible(resumeCues);
    const unsubscribe = useWorkoutStore.subscribe((state, previous) => {
      const cue = cueFor(state, previous);
      if (cue) playCue(cue);
    });
    return () => {
      stopListening();
      unsubscribe();
    };
  }, []);
}
