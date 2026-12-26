import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { parseWorkout, type StructuredWorkout } from '@/src/workouts/core/format';

interface WorkoutLibraryState {
  /** Workouts the athlete built, newest first. */
  workouts: StructuredWorkout[];
  /** Stored entries this version cannot read, kept so a later version still can. */
  unreadable: unknown[];
  hydrated: boolean;
  /** Adds the workout, or replaces the one with the same ID. */
  saveWorkout: (workout: StructuredWorkout) => void;
  deleteWorkout: (id: string) => void;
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
      hydrated: false,

      saveWorkout(workout) {
        set(({ workouts }) => ({
          workouts: workouts.some((w) => w.id === workout.id)
            ? workouts.map((w) => (w.id === workout.id ? workout : w))
            : [workout, ...workouts],
        }));
      },

      deleteWorkout(id) {
        set(({ workouts }) => ({ workouts: workouts.filter((w) => w.id !== id) }));
      },
    }),
    {
      name: 'paddleerg-workout-library',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: ({ workouts, unreadable }) => ({ workouts, unreadable }),
      merge: (persisted, current) => {
        const p = persisted as { workouts?: unknown; unreadable?: unknown } | undefined;
        return {
          ...current,
          ...sortStoredWorkouts([...asArray(p?.workouts), ...asArray(p?.unreadable)]),
        };
      },
      onRehydrateStorage: () => () => {
        Promise.resolve().then(() => useWorkoutLibraryStore.setState({ hydrated: true }));
      },
    }
  )
);
