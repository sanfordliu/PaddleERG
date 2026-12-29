import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import type { SavedWorkout } from '@/src/store/workoutRecord';

/**
 * Workouts the server has not confirmed yet, kept on the device until it does. On the web they are
 * in IndexedDB, because localStorage holds only about 5 hours of workouts in total. AsyncStorage,
 * which is localStorage there, is used when a browser refuses IndexedDB.
 */
export interface OutboxEntry {
  id: string;
  /** Cognito user ID, or null for a workout saved while signed out. */
  owner: string | null;
  workout: SavedWorkout;
}

const DB_NAME = 'paddleerg-outbox';
const STORE = 'workouts';
const KEY_PREFIX = 'paddleerg-outbox:';

const isWeb = () => Platform.OS === 'web';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE, { keyPath: 'id' });
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('Storage is blocked by another tab'));
  });
}

/** Resolves when the change is on disk, not only when the request succeeds. */
async function inDb(mode: IDBTransactionMode, work: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, mode, { durability: 'strict' });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      work(tx.objectStore(STORE));
    });
  } finally {
    db.close();
  }
}

const fallback = {
  put: (entry: OutboxEntry) => AsyncStorage.setItem(KEY_PREFIX + entry.id, JSON.stringify(entry)),
  async get(id: string): Promise<OutboxEntry | null> {
    const raw = await AsyncStorage.getItem(KEY_PREFIX + id);
    return raw ? (JSON.parse(raw) as OutboxEntry) : null;
  },
  remove: (id: string) => AsyncStorage.removeItem(KEY_PREFIX + id),
  async ids(): Promise<string[]> {
    const keys = await AsyncStorage.getAllKeys();
    return keys.filter((k) => k.startsWith(KEY_PREFIX)).map((k) => k.slice(KEY_PREFIX.length));
  },
};

/** Rejects when the device could not store it. */
export async function putEntry(entry: OutboxEntry): Promise<void> {
  if (!isWeb()) return fallback.put(entry);
  try {
    await inDb('readwrite', (store) => store.put(entry));
  } catch {
    return fallback.put(entry);
  }
  await fallback.remove(entry.id);
  // Asks the browser not to clear this data when the disk is low. It may say no.
  void navigator.storage?.persist?.().catch(() => false);
}

/** Null when it is not on the device. Rejects when that is not known. */
export async function getEntry(id: string): Promise<OutboxEntry | null> {
  // A copy here is the newest one, because storing it in IndexedDB removes it.
  const stored = await fallback.get(id);
  if (stored || !isWeb()) return stored;
  let entry: OutboxEntry | null = null;
  await inDb('readonly', (store) => {
    const get = store.get(id);
    get.onsuccess = () => (entry = (get.result as OutboxEntry | undefined) ?? null);
  });
  return entry;
}

export async function removeEntry(id: string): Promise<void> {
  const inFallback = !isWeb() || (await fallback.get(id)) !== null;
  await fallback.remove(id);
  if (!isWeb()) return;
  try {
    await inDb('readwrite', (store) => store.delete(id));
  } catch (e) {
    if (!inFallback) throw e;
  }
}

/** Reads one entry at a time, so many workouts and their samples are never in memory together. */
export async function mapEntries<T>(map: (entry: OutboxEntry) => T): Promise<T[]> {
  const out = new Map<string, T>();
  if (isWeb()) {
    try {
      await inDb('readonly', (store) => {
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
          if (!cursor.result) return;
          const entry = cursor.result.value as OutboxEntry;
          out.set(entry.id, map(entry));
          cursor.result.continue();
        };
      });
    } catch {
      // Whatever this browser refused to put there is below.
    }
  }
  for (const id of await fallback.ids()) {
    const entry = await fallback.get(id);
    if (entry) out.set(id, map(entry));
  }
  return [...out.values()];
}
