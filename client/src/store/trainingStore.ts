import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  EMPTY_TRAINING,
  acceptChange,
  addEffort,
  declineChange,
  markSeen,
  undoChange,
  type BandKind,
  type TrainingContext,
  type TrainingState,
} from '@/src/metrics/trainingBands';
import { summarizeEffort } from '@/src/metrics/trainingEfforts';
import { useAthleteStore } from '@/src/store/athleteStore';
import type { SavedWorkout } from '@/src/store/workoutRecord';
import { useWorkoutStore } from '@/src/store/workoutStore';

interface TrainingStore extends TrainingState {
  /** When the test workout offer was last dismissed on the workout screen. */
  testDismissedAt: number | null;
  addWorkouts: (workouts: readonly SavedWorkout[]) => void;
  accept: (kind: BandKind) => void;
  decline: (kind: BandKind) => void;
  undo: (kind: BandKind) => void;
  dismissNote: (kind: BandKind) => void;
  dismissTest: () => void;
}

export function trainingContext(): TrainingContext {
  const { profile, hrZones } = useAthleteStore.getState();
  return { birthYear: profile.birthYear, manualMaxHr: hrZones.maxHr };
}

/** Bands worked out from saved workouts. Keeps small summaries, never the samples. */
export const useTrainingStore = create<TrainingStore>()(
  persist(
    (set, get) => ({
      ...EMPTY_TRAINING,
      testDismissedAt: null,

      addWorkouts(workouts) {
        const known = new Set(get().efforts.map((e) => e.id));
        const added = workouts
          .filter((w) => !known.has(w.id))
          .sort((a, b) => a.endedAt - b.endedAt);
        if (!added.length) return;
        const ctx = trainingContext();
        set(added.reduce<TrainingState>((s, w) => addEffort(s, summarizeEffort(w), ctx), get()));
      },
      accept: (kind) => set((s) => acceptChange(s, kind)),
      decline: (kind) => set((s) => declineChange(s, kind, Date.now())),
      undo: (kind) => set((s) => undoChange(s, kind, Date.now())),
      dismissNote: (kind) => set((s) => markSeen(s, kind)),
      dismissTest: () => set({ testDismissedAt: Date.now() }),
    }),
    {
      name: 'paddleerg-training',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: ({ efforts, bands, since, applied, asking, testDismissedAt }) => ({
        efforts,
        bands,
        since,
        applied,
        asking,
        testDismissedAt,
      }),
    }
  )
);

/** Wait for every store, or saved bands and manual values would look missing. */
function addSavedWorkouts() {
  const stores = [useTrainingStore, useAthleteStore, useWorkoutStore];
  if (!stores.every((s) => s.persist.hasHydrated())) return;
  useTrainingStore.getState().addWorkouts(useWorkoutStore.getState().savedWorkouts);
}

useTrainingStore.persist.onFinishHydration(addSavedWorkouts);
useAthleteStore.persist.onFinishHydration(addSavedWorkouts);
useWorkoutStore.persist.onFinishHydration(addSavedWorkouts);
useWorkoutStore.subscribe((next, prev) => {
  if (next.savedWorkouts !== prev.savedWorkouts) addSavedWorkouts();
});
