import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { parseAiDraft, type AiWorkoutDraft, type StructuredWorkout } from '@paddleerg/shared';
import { parseWorkout } from '@/src/workouts/core/format';

export interface LibraryAiMeta {
  draft: AiWorkoutDraft;
  edited: boolean;
  thresholdPaceSecondsPer500m: number | null;
}

interface WorkoutLibraryState {
  /** Workouts the athlete built, newest first. */
  workouts: StructuredWorkout[];
  /** Stored entries this version cannot read, kept so a later version still can. */
  unreadable: unknown[];
  /** IDs deleted on this device that the account has not confirmed yet. */
  deletedIds: string[];
  /** Drafts kept beside AI workouts so later band changes can offer a pace update. */
  aiById: Record<string, LibraryAiMeta>;
  hydrated: boolean;
  /** Adds the workout, or replaces the one with the same ID. */
  saveWorkout: (workout: StructuredWorkout, ai?: LibraryAiMeta | null) => void;
  saveAiMeta: (id: string, ai: LibraryAiMeta | null) => void;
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

export function parseLibraryAi(value: unknown): LibraryAiMeta | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as { draft?: unknown; edited?: unknown; thresholdPaceSecondsPer500m?: unknown };
  const draft = parseAiDraft(raw.draft);
  if (!draft.ok || typeof raw.edited !== 'boolean') return null;
  const pace = raw.thresholdPaceSecondsPer500m;
  return {
    draft: draft.draft,
    edited: raw.edited,
    thresholdPaceSecondsPer500m:
      typeof pace === 'number' && Number.isFinite(pace) ? pace : pace == null ? null : null,
  };
}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function asAiMap(value: unknown): Record<string, LibraryAiMeta> {
  if (!value || typeof value !== 'object') return {};
  const next: Record<string, LibraryAiMeta> = {};
  for (const [id, meta] of Object.entries(value as Record<string, unknown>)) {
    const parsed = parseLibraryAi(meta);
    if (parsed) next[id] = parsed;
  }
  return next;
}

export const useWorkoutLibraryStore = create<WorkoutLibraryState>()(
  persist(
    (set) => ({
      workouts: [],
      unreadable: [],
      deletedIds: [],
      aiById: {},
      hydrated: false,

      saveWorkout(workout, ai) {
        set(({ workouts, deletedIds, aiById }) => {
          const nextAi = { ...aiById };
          if (ai) nextAi[workout.id] = ai;
          else if (ai === null) delete nextAi[workout.id];
          return {
            workouts: workouts.some((w) => w.id === workout.id)
              ? workouts.map((w) => (w.id === workout.id ? workout : w))
              : [workout, ...workouts],
            deletedIds: deletedIds.filter((id) => id !== workout.id),
            aiById: nextAi,
          };
        });
      },

      saveAiMeta(id, ai) {
        set(({ aiById }) => {
          const next = { ...aiById };
          if (ai) next[id] = ai;
          else delete next[id];
          return { aiById: next };
        });
      },

      deleteWorkout(id) {
        set(({ workouts, deletedIds, aiById }) => {
          const nextAi = { ...aiById };
          delete nextAi[id];
          return {
            workouts: workouts.filter((w) => w.id !== id),
            deletedIds: deletedIds.includes(id) ? deletedIds : [...deletedIds, id],
            aiById: nextAi,
          };
        });
      },

      confirmDeleted(id) {
        set(({ deletedIds }) => ({ deletedIds: deletedIds.filter((each) => each !== id) }));
      },
    }),
    {
      name: 'paddleerg-workout-library',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: ({ workouts, unreadable, deletedIds, aiById }) => ({
        workouts,
        unreadable,
        deletedIds,
        aiById,
      }),
      merge: (persisted, current) => {
        const p = persisted as {
          workouts?: unknown;
          unreadable?: unknown;
          deletedIds?: unknown;
          aiById?: unknown;
        } | undefined;
        return {
          ...current,
          ...sortStoredWorkouts([...asArray(p?.workouts), ...asArray(p?.unreadable)]),
          deletedIds: asArray(p?.deletedIds).filter((id): id is string => typeof id === 'string'),
          aiById: asAiMap(p?.aiById),
        };
      },
      onRehydrateStorage: () => () => {
        Promise.resolve().then(() => useWorkoutLibraryStore.setState({ hydrated: true }));
      },
    }
  )
);
