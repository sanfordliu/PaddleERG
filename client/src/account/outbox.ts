import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import type { SavedWorkout } from '@/src/store/workoutRecord';

/**
 * Workouts the server has not confirmed yet, kept on the device until it does. On the web they are
 * in IndexedDB, because localStorage holds only about 5 hours of workouts in total.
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

const web = Platform.OS === 'web';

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

export async function putEntry(entry: OutboxEntry): Promise<void> {
  if (web) {
    await inDb('readwrite', (store) => store.put(entry));
    // Asks the browser not to clear this data when the disk is low. It may say no.
    void navigator.storage?.persist?.().catch(() => false);
  } else {
    await AsyncStorage.setItem(KEY_PREFIX + entry.id, JSON.stringify(entry));
  }
}

export async function getEntry(id: string): Promise<OutboxEntry | null> {
  if (web) {
    let entry: OutboxEntry | null = null;
    await inDb('readonly', (store) => {
      const get = store.get(id);
      get.onsuccess = () => (entry = (get.result as OutboxEntry | undefined) ?? null);
    });
    return entry;
  }
  const raw = await AsyncStorage.getItem(KEY_PREFIX + id);
  return raw ? (JSON.parse(raw) as OutboxEntry) : null;
}

export async function removeEntry(id: string): Promise<void> {
  if (web) await inDb('readwrite', (store) => store.delete(id));
  else await AsyncStorage.removeItem(KEY_PREFIX + id);
}

/** Reads one entry at a time, so many workouts and their samples are never in memory together. */
export async function mapEntries<T>(map: (entry: OutboxEntry) => T): Promise<T[]> {
  const out: T[] = [];
  if (web) {
    await inDb('readonly', (store) => {
      const cursor = store.openCursor();
      cursor.onsuccess = () => {
        if (!cursor.result) return;
        out.push(map(cursor.result.value as OutboxEntry));
        cursor.result.continue();
      };
    });
    return out;
  }
  for (const key of await AsyncStorage.getAllKeys()) {
    if (!key.startsWith(KEY_PREFIX)) continue;
    const entry = await getEntry(key.slice(KEY_PREFIX.length));
    if (entry) out.push(map(entry));
  }
  return out;
}
