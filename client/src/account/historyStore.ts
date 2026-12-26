import { create } from 'zustand';
import { AccountRequestError, accountApi, type AccountErrorKind } from '@/src/account/api';
import type { AccountWorkout } from '@/src/account/types';

interface HistoryState {
  user: string | null;
  /** Newest first. */
  workouts: AccountWorkout[];
  /** Where the next page starts, or null when everything is loaded. */
  cursor: string | null;
  status: 'idle' | 'loading' | 'ready';
  error: { kind: AccountErrorKind; message: string } | null;
  /** Clears everything when the user changes. History is never stored on the device. */
  setUser: (user: string | null) => void;
  /** Loads the first page again, keeping what is shown until it arrives. */
  load: () => Promise<void>;
  loadMore: () => Promise<void>;
  /** A workout the server just confirmed. */
  add: (user: string, workout: AccountWorkout) => void;
  remove: (id: string) => Promise<void>;
}

const EMPTY: Pick<HistoryState, 'workouts' | 'cursor' | 'status' | 'error'> = {
  workouts: [],
  cursor: null,
  status: 'idle',
  error: null,
};

export function toAccountError(e: unknown): AccountRequestError {
  return e instanceof AccountRequestError
    ? e
    : new AccountRequestError('retry', 'Something went wrong.');
}

/** Newest first, without repeats. A new page can overlap when a workout was added meanwhile. */
function merge(...lists: (readonly AccountWorkout[])[]): AccountWorkout[] {
  const byId = new Map(lists.flat().map((w) => [w.id, w]));
  return [...byId.values()].sort((a, b) => b.summary.startedAt - a.summary.startedAt);
}

/** Deleted during this visit, so an answer that was already on its way cannot bring them back. */
const deleted = new Set<string>();
export const isDeleted = (id: string) => deleted.has(id);

export const useHistoryStore = create<HistoryState>((set, get) => {
  /** Counts loads, so an answer for an earlier user or load is ignored. */
  let run = 0;
  /** Confirmed while a page was loading, so that page can be from before them. */
  let confirmed: AccountWorkout[] = [];

  async function fetchPage(cursor: string | null): Promise<void> {
    const { user } = get();
    if (!user) return;
    const current = ++run;
    confirmed = [];
    set({ status: 'loading', error: null });
    try {
      const page = await accountApi.list(user, cursor);
      if (current !== run) return;
      const added = [...page.workouts, ...confirmed].filter((w) => !deleted.has(w.id));
      set((s) => ({
        workouts: cursor ? merge(s.workouts, added) : merge(added),
        cursor: page.cursor,
        status: 'ready',
      }));
    } catch (e) {
      if (current !== run) return;
      const { kind, message } = toAccountError(e);
      set({ status: 'ready', error: { kind, message } });
    }
  }

  return {
    user: null,
    ...EMPTY,

    setUser(user) {
      if (user === get().user) return;
      run += 1;
      deleted.clear();
      set({ ...EMPTY, user });
    },
    load: () => fetchPage(null),
    async loadMore() {
      const { cursor, status } = get();
      if (cursor && status !== 'loading') await fetchPage(cursor);
    },
    add(user, workout) {
      if (user !== get().user || get().status === 'idle') return;
      confirmed.push(workout);
      set((s) => ({ workouts: merge(s.workouts, [workout]) }));
    },
    async remove(id) {
      const { user } = get();
      if (!user) return;
      try {
        await accountApi.remove(user, id);
      } catch (e) {
        if (toAccountError(e).kind !== 'not-found') throw e;
      }
      if (get().user !== user) return;
      deleted.add(id);
      set((s) => ({ workouts: s.workouts.filter((w) => w.id !== id) }));
    },
  };
});
