import { create } from 'zustand';
import { AccountRequestError, accountApi, type AccountErrorKind } from '@/src/account/api';
import {
  getEntry,
  mapEntries,
  putEntry,
  removeEntry,
  type OutboxEntry,
} from '@/src/account/outbox';
import { toUpload } from '@/src/account/record';
import type { AccountWorkout } from '@/src/account/types';
import { uploadWorkout } from '@/src/account/upload';
import { currentUserId } from '@/src/store/authStore';
import type { SavedWorkout } from '@/src/store/workoutRecord';

/** A workout the server has not confirmed. Everything but `workout` is only for the screens. */
export interface PendingWorkout {
  id: string;
  /** Null for a workout saved while signed out. */
  owner: string | null;
  workout: AccountWorkout;
  /** `failed` needs the user. `waiting` is sent as soon as that is possible. */
  status: 'waiting' | 'sending' | 'failed';
  /** Share sent, from 0 to 1. */
  progress: number;
  /** Why the server refused it. */
  message: string | null;
  /** False when the device could not store it, so it is only in this page. */
  onDevice: boolean;
}

interface PendingState {
  loaded: boolean;
  pending: PendingWorkout[];
  /** Why waiting workouts are not being sent. */
  blocked: AccountErrorKind | null;
}

export const usePendingStore = create<PendingState>(() => ({
  loaded: false,
  pending: [],
  blocked: null,
}));

const { getState, setState } = usePendingStore;

/** Copies the device could not store. */
const inMemory = new Map<string, OutboxEntry>();

/** Being deleted on the server, so sending one now would bring it back. */
const deleting = new Set<string>();

const RETRY_MS = [5_000, 15_000, 60_000, 300_000];
let failures = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let onConfirmed: (workout: PendingWorkout, owner: string) => void = () => {};
let canSend: () => boolean = () => false;
let beforeRetry: () => Promise<void> = async () => {};

/** Set once at startup. Keeps this module free of the stores that depend on it. */
export function configurePending(options: {
  onConfirmed: typeof onConfirmed;
  canSend: typeof canSend;
  beforeRetry: typeof beforeRetry;
}): void {
  ({ onConfirmed, canSend, beforeRetry } = options);
}

export function toAccountWorkout(workout: SavedWorkout): AccountWorkout {
  const { detail: _detail, ...rest } = toUpload(workout);
  return { ...rest, id: workout.id, savedAt: null, sampleChunks: 0 };
}

const toPending = ({ id, owner, workout }: OutboxEntry): PendingWorkout => ({
  id,
  owner,
  workout: toAccountWorkout(workout),
  status: 'waiting',
  progress: 0,
  message: null,
  onDevice: true,
});

const find = (id: string) => getState().pending.find((p) => p.id === id);

function patch(id: string, change: Partial<PendingWorkout>): void {
  setState((s) => ({ pending: s.pending.map((p) => (p.id === id ? { ...p, ...change } : p)) }));
}

const readEntry = async (id: string) => inMemory.get(id) ?? (await getEntry(id));

async function store(entry: OutboxEntry): Promise<boolean> {
  try {
    await putEntry(entry);
    inMemory.delete(entry.id);
    return true;
  } catch {
    inMemory.set(entry.id, entry);
    return false;
  }
}

/** Reads what earlier visits left to send. */
export async function loadPending(): Promise<void> {
  let stored: PendingWorkout[] = [];
  try {
    stored = await mapEntries(toPending);
  } catch {
    // Without device storage, workouts are still sent from memory.
  }
  setState((s) => ({
    loaded: true,
    pending: [...stored.filter((p) => !s.pending.some((q) => q.id === p.id)), ...s.pending],
  }));
}

/** Keeps a workout until the server confirms it. Resolves once it is stored, or could not be. */
export async function addPending(workout: SavedWorkout, owner: string | null): Promise<boolean> {
  const known = find(workout.id);
  if (known) return known.onDevice;
  const entry: OutboxEntry = { id: workout.id, owner, workout };
  inMemory.set(entry.id, entry);
  setState((s) => ({ pending: [...s.pending, toPending(entry)] }));
  const onDevice = await store(entry);
  if (!onDevice) patch(entry.id, { onDevice });
  void sendPending();
  return onDevice;
}

const forget = (id: string) => setState((s) => ({ pending: s.pending.filter((p) => p.id !== id) }));

/** Tries again to store what is only in memory. Closing the summary can free the space for it. */
export async function storeUnsaved(): Promise<void> {
  for (const entry of [...inMemory.values()]) {
    if (!(await store(entry))) continue;
    if (find(entry.id)) patch(entry.id, { onDevice: true });
    // Confirmed or deleted meanwhile.
    else await removeEntry(entry.id).catch(() => {});
  }
}

/** Gives workouts saved while signed out to a user. Returns those that are now theirs. */
export async function claimPending(ids: readonly string[], owner: string): Promise<string[]> {
  const claimed: string[] = [];
  await withLock('paddleerg-claim', async () => {
    for (const id of ids) {
      if (find(id)?.owner !== null) continue;
      try {
        const entry = await readEntry(id);
        // Another tab sent it, deleted it, or gave it to someone.
        if (!entry) forget(id);
        else if (entry.owner !== null) patch(id, { owner: entry.owner });
        else {
          patch(id, { onDevice: await store({ ...entry, owner }), owner });
          claimed.push(id);
        }
      } catch {
        // Not readable now. It stays unclaimed, so it can be added later.
      }
    }
  });
  void sendPending();
  return claimed;
}

/** Forgets a workout for good. The user must have confirmed this. Rejects if it is not deleted. */
export async function deletePending(id: string): Promise<void> {
  const pending = find(id);
  if (!pending) return;
  if (pending.status === 'sending') {
    throw new AccountRequestError('retry', 'It is being sent right now. Try again in a moment.');
  }
  deleting.add(id);
  try {
    // First, because all of it is on the server when only the confirmation was lost.
    if (pending.owner) await accountApi.remove(pending.owner, id);
    try {
      await removeEntry(id);
    } catch (e) {
      // A device that could not store it can refuse this too.
      if (!inMemory.has(id)) throw e;
    }
    inMemory.delete(id);
    forget(id);
  } finally {
    deleting.delete(id);
  }
}

function scheduleRetry(): void {
  const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)];
  failures += 1;
  retryTimer = setTimeout(() => void beforeRetry().then(sendPending), wait);
}

async function confirm(id: string, owner: string): Promise<void> {
  // A copy that stays behind is harmless: the server ignores a workout it already has.
  await removeEntry(id).catch(() => {});
  inMemory.delete(id);
  const pending = find(id);
  forget(id);
  if (pending) onConfirmed(pending, owner);
}

/** Returns why it was not sent, or null when the server has it or refused it. */
async function sendOne(id: string, owner: string): Promise<AccountErrorKind | null> {
  patch(id, { status: 'sending', progress: 0, message: null });
  let entry: OutboxEntry | null = null;
  try {
    entry = await readEntry(id);
    if (entry) await uploadWorkout(owner, entry.workout, (progress) => patch(id, { progress }));
    // Another tab sent it or deleted it. Only the server knows which.
    else await accountApi.get(owner, id);
    await confirm(id, owner);
    return null;
  } catch (e) {
    const { kind, message } =
      e instanceof AccountRequestError
        ? e
        : new AccountRequestError('retry', 'Something went wrong.');
    if (kind === 'not-found' && !entry) {
      forget(id);
      return null;
    }
    if (kind === 'rejected') {
      patch(id, { status: 'failed', message });
      return null;
    }
    patch(id, { status: 'waiting' });
    // Another tab is deleting it, or the server dropped the upload. Its device copy will tell.
    return kind === 'not-found' ? 'retry' : kind;
  }
}

async function sendAll(): Promise<void> {
  const tried = new Set<string>();
  let blocked: AccountErrorKind | null = null;
  while (canSend()) {
    const owner = currentUserId();
    if (!owner) break;
    const next = getState().pending.find(
      (p) =>
        p.owner === owner && p.status === 'waiting' && !tried.has(p.id) && !deleting.has(p.id)
    );
    if (!next) break;
    tried.add(next.id);
    const reason = await sendOne(next.id, owner);
    blocked = reason ?? blocked;
    // Anything else can be about this one workout, so try the others too.
    if (reason === 'offline' || reason === 'signin' || reason === 'off') break;
  }
  const hasWaiting = getState().pending.some((p) => p.status === 'waiting');
  if (hasWaiting && !canSend()) blocked = 'off';
  setState({ blocked });
  if (retryTimer) clearTimeout(retryTimer);
  if (blocked) scheduleRetry();
  else failures = 0;
}

/** Runs in one tab at a time. Two tabs sending would keep replacing each other's upload. */
async function withLock(name: string, work: () => Promise<void>): Promise<void> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return work();
  await locks.request(name, work);
}

let sending = false;
let sendAgain = false;

/** Sends every waiting workout of the signed-in user, one at a time. Safe to call at any time. */
export async function sendPending(): Promise<void> {
  if (sending) {
    sendAgain = true;
    return;
  }
  sending = true;
  try {
    do {
      sendAgain = false;
      await withLock('paddleerg-outbox', sendAll);
    } while (sendAgain);
  } finally {
    sending = false;
  }
}

/** Tries again now, including workouts the server refused. */
export function retryPending(id?: string): void {
  failures = 0;
  setState((s) => ({
    pending: s.pending.map((p) =>
      p.status === 'failed' && (!id || p.id === id) ? { ...p, status: 'waiting', message: null } : p
    ),
  }));
  void sendPending();
}

/** The full workout, for its detail screen. */
export async function readPending(id: string): Promise<SavedWorkout | null> {
  return (await readEntry(id).catch(() => null))?.workout ?? null;
}
