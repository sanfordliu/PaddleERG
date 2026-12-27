import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { parseWorkout, type StructuredWorkout } from '@/src/workouts/core/format';

interface WorkoutLibraryState {
  /** Workouts the athlete built, newest first. */
  workouts: StructuredWorkout[];
  /** Stored entries this version cannot read, kept so a later version still can. */
  unreadable: unknown[];
  /** IDs deleted on this device that the account has not confirmed yet. */
  deletedIds: string[];
  hydrated: boolean;
  /** Adds the workout, or replaces the one with the same ID. */
  saveWorkout: (workout: StructuredWorkout) => void;
  deleteWorkout: (id: string) => void;
  confirmDeleted: (id: string) => void;
}

export function sortStoredWorkouts(entries: unknown[]): {
  workouts: StructuredWorkout[];
  unreadable: unknown[];
} {
  const workouts: StructuredWorkout[] = [];
  const unreadable: unknown[] = [];
  for (const entry of entries) {
    const result = parseWorkout(entry);
    if (result.ok) workouts.push(result.workout);
    else unreadable.push(entry);
  }
  return { workouts, unreadable };
}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export const useWorkoutLibraryStore = create<WorkoutLibraryState>()(
  persist(
    (set) => ({
      workouts: [],
      unreadable: [],
      deletedIds: [],
      hydrated: false,

      saveWorkout(workout) {
        set(({ workouts, deletedIds }) => ({
          workouts: workouts.some((w) => w.id === workout.id)
            ? workouts.map((w) => (w.id === workout.id ? workout : w))
            : [workout, ...workouts],
          deletedIds: deletedIds.filter((id) => id !== workout.id),
        }));
      },

      deleteWorkout(id) {
        set(({ workouts, deletedIds }) => ({
          workouts: workouts.filter((w) => w.id !== id),
          deletedIds: deletedIds.includes(id) ? deletedIds : [...deletedIds, id],
        }));
      },

      confirmDeleted(id) {
        set(({ deletedIds }) => ({ deletedIds: deletedIds.filter((each) => each !== id) }));
      },
    }),
    {
      name: 'paddleerg-workout-library',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: ({ workouts, unreadable, deletedIds }) => ({ workouts, unreadable, deletedIds }),
      merge: (persisted, current) => {
        const p = persisted as {
          workouts?: unknown;
          unreadable?: unknown;
          deletedIds?: unknown;
        } | undefined;
        return {
          ...current,
          ...sortStoredWorkouts([...asArray(p?.workouts), ...asArray(p?.unreadable)]),
          deletedIds: asArray(p?.deletedIds).filter((id): id is string => typeof id === 'string'),
        };
      },
      onRehydrateStorage: () => () => {
        Promise.resolve().then(() => useWorkoutLibraryStore.setState({ hydrated: true }));
      },
    }
  )
);
