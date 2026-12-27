import { AccountRequestError, accountApi } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { currentUserId } from '@/src/store/authStore';
import { parseLibraryAi, useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import { parseWorkout, type StructuredWorkout } from '@/src/workouts/core/format';

const versions = new Map<string, number>();

export function rememberLibraryVersion(id: string, version: number): void {
  versions.set(id, version);
}

export function libraryVersion(id: string): number | null {
  return versions.get(id) ?? null;
}

export function forgetLibraryVersions(): void {
  versions.clear();
}

function liveUser(): string | null {
  if (!useAccountStore.getState().live) return null;
  return currentUserId();
}

/** Writes one saved workout to the account. The device copy stays until this succeeds. */
export async function pushLibraryWorkout(workout: StructuredWorkout): Promise<void> {
  const userId = liveUser();
  if (!userId) return;
  try {
    const ai = useWorkoutLibraryStore.getState().aiById[workout.id] ?? null;
    const pushed = await accountApi.putLibrary(userId, workout.id, {
      workout,
      ai,
      version: libraryVersion(workout.id),
    });
    rememberLibraryVersion(workout.id, pushed.version);
  } catch {
    // The next sync sends it again. The device copy is the one the athlete sees.
  }
}

/** Removes one saved workout from the account. Safe to repeat. */
export async function removeLibraryWorkout(id: string): Promise<void> {
  const userId = liveUser();
  if (!userId) return;
  try {
    await accountApi.removeLibrary(userId, id);
    versions.delete(id);
    useWorkoutLibraryStore.getState().confirmDeleted(id);
  } catch (e) {
    if (e instanceof AccountRequestError && e.kind === 'not-found') {
      useWorkoutLibraryStore.getState().confirmDeleted(id);
    }
  }
}

/** Reloads saved workouts from the account, including ones the coaching chat saved. */
export async function refreshLibraryFromAccount(): Promise<void> {
  const userId = liveUser();
  if (!userId) return;
  const remote = await accountApi.listLibrary(userId);
  const store = useWorkoutLibraryStore.getState();
  const deleted = new Set(store.deletedIds);
  const known = new Set(store.workouts.map((workout) => workout.id));
  for (const entry of remote.workouts) {
    rememberLibraryVersion(entry.id, entry.version);
    if (deleted.has(entry.id) || known.has(entry.id)) continue;
    const parsed = parseWorkout(entry.workout);
    if (!parsed.ok) continue;
    store.saveWorkout(parsed.workout, parseLibraryAi(entry.ai));
  }
}

/** Sends library saves and deletes to the account as soon as they happen on this device. */
export function watchLibraryAccount(): void {
  let previous = useWorkoutLibraryStore.getState();
  useWorkoutLibraryStore.subscribe((state) => {
    const before = previous;
    previous = state;
    if (!state.hydrated) return;
    for (const workout of state.workouts) {
      const old = before.workouts.find((each) => each.id === workout.id);
      const aiChanged =
        JSON.stringify(before.aiById[workout.id] ?? null) !==
        JSON.stringify(state.aiById[workout.id] ?? null);
      if (!old || JSON.stringify(old) !== JSON.stringify(workout) || aiChanged) {
        void pushLibraryWorkout(workout);
      }
    }
    for (const id of state.deletedIds) {
      if (!before.deletedIds.includes(id)) void removeLibraryWorkout(id);
    }
  });
}
