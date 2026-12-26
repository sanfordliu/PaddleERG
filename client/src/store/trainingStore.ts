import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import {
  EMPTY_TRAINING,
  acceptChange,
  addEffort,
  declineChange,
  markSeen,
  removeEfforts,
  undoChange,
  type BandKind,
  type TrainingContext,
  type TrainingState,
} from '@/src/metrics/trainingBands';
import { summarizeEffort, type WorkoutEffort } from '@/src/metrics/trainingEfforts';
import { useAthleteStore } from '@/src/store/athleteStore';
import type { SavedWorkout } from '@/src/store/workoutRecord';
import { useWorkoutStore } from '@/src/store/workoutStore';

/** Cognito user ID, or null for workouts and bands that belong to the device. */
type Owner = string | null;

interface Bands extends TrainingState {
  /** When the test workout offer was last dismissed on the workout screen. */
  testDismissedAt: number | null;
}

interface TrainingStore extends Bands {
  /** Whose bands are in use, at the top level of this store. */
  owner: Owner;
  /** Bands of everyone else who used this browser. */
  others: Record<string, Bands>;
  switchTo: (owner: Owner) => void;
  /** Adds to the bands in use, or to those of `owner`. */
  addEfforts: (efforts: readonly WorkoutEffort[], owner?: Owner) => void;
  addWorkouts: (workouts: readonly SavedWorkout[], owner?: Owner) => void;
  removeWorkouts: (ids: Iterable<string>, owner?: Owner) => void;
  /** Clears the device's bands, and gives a user what comes from the workouts they took over. */
  adoptDeviceBands: (owner: string, workoutIds: ReadonlySet<string>) => void;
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

const NO_BANDS: Bands = { ...EMPTY_TRAINING, testDismissedAt: null };
const DEVICE = 'device';
const keyOf = (owner: Owner) => owner ?? DEVICE;

const bandsOf = ({ efforts, bands, since, applied, asking, testDismissedAt }: Bands): Bands => ({
  efforts,
  bands,
  since,
  applied,
  asking,
  testDismissedAt,
});

/** Changes one owner's bands, whether or not they are in use. */
function change(
  state: TrainingStore,
  owner: Owner,
  update: (bands: Bands) => TrainingState
): Partial<TrainingStore> {
  if (owner === state.owner) return update(bandsOf(state));
  const current = state.others[keyOf(owner)] ?? NO_BANDS;
  return { others: { ...state.others, [keyOf(owner)]: { ...current, ...update(current) } } };
}

/** Bands worked out from saved workouts. Keeps small summaries, never the samples. */
export const useTrainingStore = create<TrainingStore>()(
  persist(
    (set, get) => ({
      ...NO_BANDS,
      owner: null,
      others: {},

      switchTo(owner) {
        const state = get();
        if (owner === state.owner) return;
        const { [keyOf(owner)]: next = NO_BANDS, ...others } = state.others;
        set({ ...next, owner, others: { ...others, [keyOf(state.owner)]: bandsOf(state) } });
      },
      addEfforts(efforts, owner = get().owner) {
        const ctx = trainingContext();
        const sorted = [...efforts].sort((a, b) => a.endedAt - b.endedAt);
        if (!sorted.length) return;
        set((s) =>
          change(s, owner, (bands) =>
            sorted.reduce<TrainingState>((next, e) => addEffort(next, e, ctx), bands)
          )
        );
      },
      addWorkouts(workouts, owner = get().owner) {
        const state = get();
        const { efforts } =
          owner === state.owner ? state : (state.others[keyOf(owner)] ?? NO_BANDS);
        const known = new Set(efforts.map((e) => e.id));
        state.addEfforts(workouts.filter((w) => !known.has(w.id)).map(summarizeEffort), owner);
      },
      removeWorkouts(ids, owner = get().owner) {
        const removed = new Set(ids);
        set((s) => change(s, owner, (bands) => removeEfforts(bands, removed, trainingContext())));
      },
      adoptDeviceBands(owner, workoutIds) {
        const state = get();
        const device = state.owner === null ? bandsOf(state) : (state.others[DEVICE] ?? NO_BANDS);
        const own = state.owner === owner ? state : (state.others[owner] ?? NO_BANDS);
        const isNew = !own.efforts.length && !Object.keys(own.bands).length;
        const theirs = device.efforts.filter((e) => workoutIds.has(e.id));
        // Another tab can have given some of these workouts to someone else.
        const allTheirs = theirs.length === device.efforts.length;
        if (isNew && allTheirs) set((s) => change(s, owner, () => device));
        else state.addEfforts(theirs, owner);
        set((s) => change(s, null, () => NO_BANDS));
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
      // The top level keeps the format from before accounts, so older data still loads.
      partialize: (s) => ({ ...bandsOf(s), owner: s.owner, others: s.others }),
    }
  )
);

/** Wait for every store, or saved bands and manual values would look missing. */
const ready = () =>
  [useTrainingStore, useAthleteStore, useWorkoutStore].every((s) => s.persist.hasHydrated());

/** Workouts on the device belong to the device's bands until a user adds them to their account. */
function addSavedWorkouts() {
  if (ready()) useTrainingStore.getState().addWorkouts(useWorkoutStore.getState().savedWorkouts, null);
}

useTrainingStore.persist.onFinishHydration(addSavedWorkouts);
useAthleteStore.persist.onFinishHydration(addSavedWorkouts);
useWorkoutStore.persist.onFinishHydration(addSavedWorkouts);
useWorkoutStore.subscribe((next, prev) => {
  // Not when some are removed: those that are left can already be in the bands of a user.
  if (next.savedWorkouts.length > prev.savedWorkouts.length) addSavedWorkouts();
});
