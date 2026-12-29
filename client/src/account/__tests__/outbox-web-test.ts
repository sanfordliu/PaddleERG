const mockMemory = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockMemory.get(key) ?? null,
    setItem: async (key: string, value: string) => void mockMemory.set(key, value),
    removeItem: async (key: string) => void mockMemory.delete(key),
    getAllKeys: async () => [...mockMemory.keys()],
  },
}));

import { Platform } from 'react-native';
import { getEntry, mapEntries, putEntry, removeEntry, type OutboxEntry } from '@/src/account/outbox';
import type { SavedWorkout } from '@/src/store/workoutRecord';

type Row = OutboxEntry;

function installIndexedDb(fail = false) {
  const rows = new Map<string, Row>();
  const db = {
    createObjectStore() {},
    close() {},
    transaction() {
      const tx: {
        oncomplete: (() => void) | null;
        onerror: (() => void) | null;
        onabort: (() => void) | null;
        error: Error | null;
        objectStore: () => unknown;
      } = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: fail ? new Error('idb failed') : null,
        objectStore: () => ({
          put(entry: Row) {
            rows.set(entry.id, entry);
          },
          get(id: string) {
            const req: { result?: Row; onsuccess: (() => void) | null } = {
              result: rows.get(id),
              onsuccess: null,
            };
            queueMicrotask(() => req.onsuccess?.());
            return req;
          },
          delete(id: string) {
            rows.delete(id);
          },
          openCursor() {
            const values = [...rows.values()];
            let index = 0;
            const cursor: {
              result: { value: Row; continue: () => void } | null;
              onsuccess: (() => void) | null;
            } = { result: null, onsuccess: null };
            const step = () => {
              if (index >= values.length) {
                cursor.result = null;
              } else {
                const value = values[index++];
                cursor.result = {
                  value,
                  continue: () => queueMicrotask(step),
                };
              }
              cursor.onsuccess?.();
            };
            queueMicrotask(step);
            return cursor;
          },
        }),
      };
      queueMicrotask(() => {
        if (fail) tx.onerror?.();
        else tx.oncomplete?.();
      });
      return tx;
    },
  };
  Object.assign(globalThis, {
    indexedDB: {
      open() {
        const req: {
          result: typeof db;
          onupgradeneeded: (() => void) | null;
          onsuccess: (() => void) | null;
          onerror: (() => void) | null;
          onblocked: (() => void) | null;
          error: Error | null;
        } = {
          result: db,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
          error: fail ? new Error('blocked') : null,
        };
        queueMicrotask(() => {
          if (fail) {
            req.onerror?.();
            return;
          }
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    },
    navigator: {
      ...(globalThis.navigator ?? {}),
      storage: { persist: async () => true },
    },
  });
}

const entry = (id: string): OutboxEntry => ({
  id,
  owner: 'ann',
  workout: { id } as SavedWorkout,
});

describe('web outbox', () => {
  const { OS } = Platform;

  beforeEach(() => {
    mockMemory.clear();
    Platform.OS = 'web';
    installIndexedDb();
  });

  afterEach(() => {
    Platform.OS = OS;
  });

  test('stores, reads, lists, and removes IndexedDB entries', async () => {
    await putEntry(entry('w1'));
    expect(await getEntry('w1')).toMatchObject({ id: 'w1' });
    expect(await mapEntries((row) => row.id)).toEqual(['w1']);
    await removeEntry('w1');
    expect(await getEntry('w1')).toBeNull();
  });

  test('falls back to AsyncStorage when IndexedDB refuses', async () => {
    installIndexedDb(true);
    await putEntry(entry('w2'));
    expect(mockMemory.get('paddleerg-outbox:w2')).toContain('w2');
    expect(await getEntry('w2')).toMatchObject({ id: 'w2' });
    expect(await mapEntries((row) => row.id)).toEqual(['w2']);
    await removeEntry('w2');
    expect(mockMemory.has('paddleerg-outbox:w2')).toBe(false);
  });
});
