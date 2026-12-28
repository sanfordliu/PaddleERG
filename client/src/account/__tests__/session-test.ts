import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAccountStore } from '@/src/account/accountStore';
import { useCoachingCache } from '@/src/account/coachingCache';
import { useHistoryStore } from '@/src/account/historyStore';
import { getEntry, mapEntries, putEntry, removeEntry } from '@/src/account/outbox';
import { retryPending, usePendingStore } from '@/src/account/pendingStore';
import { pendingStatus } from '@/src/account/saveStatus';
import {
  currentDetails,
  deleteWorkout,
  importDeviceWorkouts,
  saveSession,
  startAccount,
  unclaimedCount,
} from '@/src/account/session';
import { useAthleteStore } from '@/src/store/athleteStore';
import { useAuthStore } from '@/src/store/authStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import { useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import { useDeviceStorageStore, useWorkoutStore } from '@/src/store/workoutStore';
import { createFakeServer } from './fakeServer';

const mockMemory = new Map<string, string>();
const mockDisk = { full: false };
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockMemory.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      // Small values still fit when a browser's storage is nearly full.
      if (mockDisk.full && /workout|outbox/.test(key)) throw new Error('QuotaExceededError');
      mockMemory.set(key, value);
    },
    removeItem: async (key: string) => void mockMemory.delete(key),
    getAllKeys: async () => [...mockMemory.keys()],
  },
}));
jest.mock('@/src/ble/adapter', () => ({
  getBleAdapter: () => ({ stopAutoReconnect: () => {}, getRememberedDeviceInfo: () => null }),
  getHrBleAdapter: () => ({ stopAutoReconnect: () => {}, getRememberedDeviceInfo: () => null }),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));

let server = createFakeServer();
const workouts = () => useWorkoutStore.getState();
const pending = () => usePendingStore.getState().pending;
const later = () => Date.now() / 1000 + 3600;

const settle = async () => {
  for (let i = 0; i < 60; i++) await new Promise<void>((resolve) => setImmediate(() => resolve()));
};

async function signIn(sub: string | null) {
  useAuthStore.setState({
    tokens: sub
      ? { accessToken: `token-${sub}`, idToken: '', refreshToken: `r-${sub}`, expiresAt: later(), sub }
      : null,
  });
  await settle();
}

let clock = Date.parse('2026-06-01T12:00:00Z');
/** Paddles a free session of `seconds`, up to the summary. */
function paddle(seconds = 700) {
  clock += 86_400_000;
  workouts().startWorkout();
  const startedAt = clock;
  useWorkoutStore.setState({
    startedAt,
    samples: Array.from({ length: seconds + 1 }, (_, i) => ({
      t: startedAt + i * 1000,
      metrics: { elapsedSeconds: i, distanceMeters: i * 4 },
    })),
    metrics: { elapsedSeconds: seconds, distanceMeters: seconds * 4 },
    phase: 'paused',
    frozenElapsedMs: seconds * 1000,
  });
  workouts().finishWorkout();
}

const save = async () => {
  await saveSession(currentDetails('Rowing', 7));
  await settle();
};

async function forgetPending() {
  for (const { id } of pending()) await removeEntry(id);
  usePendingStore.setState({ pending: [] });
}

beforeAll(async () => {
  globalThis.fetch = ((url: string, init?: RequestInit) => server.fetch(url, init)) as typeof fetch;
  // The first read runs before the mocks above exist.
  const stores = [
    useAccountStore,
    useCoachingCache,
    useWorkoutStore,
    useTrainingStore,
    useAthleteStore,
    useWorkoutLibraryStore,
  ];
  await Promise.all(stores.map((s) => s.persist.rehydrate()));
  await startAccount();
});

// Ends the retry timer.
afterAll(async () => {
  server.offline = false;
  await forgetPending();
  retryPending();
  await settle();
});

beforeEach(async () => {
  mockDisk.full = false;
  server = createFakeServer();
  await signIn(null);
  workouts().clearSaved();
  await forgetPending();
  useWorkoutStore.setState({ savedWorkouts: [] });
  useTrainingStore.setState({ ...useTrainingStore.getInitialState() });
  useAccountStore.setState({ live: true, checked: true, importDismissedBy: [] });
  await settle();
  server.requests.length = 0;
});

describe('while accounts are not available', () => {
  test('saves on the device and sends nothing', async () => {
    useAccountStore.setState({ live: false, checked: true });
    paddle();
    await save();
    expect(workouts()).toMatchObject({ sessionSaved: true, savedTo: 'device' });
    expect(workouts().savedWorkouts).toHaveLength(1);
    expect(pending()).toEqual([]);
    expect(server.requests).toEqual([]);
  });

  test('an unreachable server that never had accounts means the device', async () => {
    useAccountStore.setState({ live: false, checked: false });
    server.offline = true;
    paddle();
    await save();
    expect(workouts().savedTo).toBe('device');
  });

  test('notices when the device cannot store the workout', async () => {
    useAccountStore.setState({ live: false });
    mockDisk.full = true;
    paddle();
    await save();
    expect(useDeviceStorageStore.getState().failing).toBe(true);
    mockDisk.full = false;
    workouts().clearSaved();
    await settle();
    expect(useDeviceStorageStore.getState().failing).toBe(false);
  });
});

describe('saving to the account', () => {
  test('is confirmed only after the server has every sample, then leaves the device', async () => {
    await signIn('ann');
    paddle(1500);
    const saving = saveSession(currentDetails('Rowing', 7));
    await saving;
    expect(workouts().savedTo).toBe('sending');
    await settle();
    expect(workouts().savedTo).toBe('account');
    expect(server.workouts('ann')).toHaveLength(1);
    expect(pending()).toEqual([]);
    expect(await mapEntries((e) => e.id)).toEqual([]);
    expect(workouts().savedWorkouts).toEqual([]);
    expect(useTrainingStore.getState()).toMatchObject({ owner: 'ann', efforts: [{ sportType: 'Rowing' }] });
  });

  test('keeps the workout through a lost connection and continues where it stopped', async () => {
    await signIn('ann');
    paddle(1500);
    let chunks = 0;
    server.intercept = (_method, path) => (path.includes('/samples/') && ++chunks > 1 ? 'drop' : null);
    await save();
    expect(workouts().savedTo).toBe('sending');
    expect(usePendingStore.getState().blocked).toBe('offline');
    expect(await mapEntries((e) => e.owner)).toEqual(['ann']);
    expect(pendingStatus(pending()[0], { signedIn: true, blocked: 'offline' }).message).toMatch(
      /^Not saved yet/
    );

    server.intercept = null;
    server.requests.length = 0;
    retryPending();
    await settle();
    expect(workouts().savedTo).toBe('account');
    expect(server.requests.filter((r) => r.path.includes('/samples/'))).toHaveLength(2);
  });

  test('a lost confirmation does not make a second workout', async () => {
    await signIn('ann');
    paddle();
    const { fetch } = server;
    server.fetch = async (url, init) => {
      const res = await fetch(url, init);
      if (url.endsWith('/complete')) throw new TypeError('Failed to fetch');
      return res;
    };
    await save();
    expect(workouts().savedTo).toBe('sending');
    server.fetch = fetch;
    retryPending();
    await settle();
    expect(workouts().savedTo).toBe('account');
    expect(server.workouts('ann')).toHaveLength(1);
  });

  test('shows why the server refused, keeps the copy, and can try again', async () => {
    await signIn('ann');
    paddle();
    server.intercept = (method) =>
      method === 'PUT' ? [409, { error: 'Your account is full', code: 'quota_exceeded' }] : null;
    await save();
    expect(pending()[0]).toMatchObject({ status: 'failed', message: 'Your account is full.' });
    expect(pendingStatus(pending()[0], { signedIn: true, blocked: null })).toMatchObject({
      tone: 'error',
      action: 'retry',
    });
    expect(await mapEntries((e) => e.id)).toHaveLength(1);
    server.intercept = null;
    retryPending(pending()[0].id);
    await settle();
    expect(server.workouts('ann')).toHaveLength(1);
  });

  test('a server problem with one workout does not hold up the next', async () => {
    await signIn('ann');
    paddle();
    const session = workouts().recording!.id!;
    server.intercept = (_m, path) => (path.includes(session) ? [500, { error: 'Broken' }] : null);
    await save();
    workouts().closeSavedSummary();
    paddle();
    await save();
    expect(server.workouts('ann')).toHaveLength(1);
    expect(server.workouts('ann')[0][0]).not.toContain(session);
    expect(pending()).toMatchObject([{ id: expect.stringContaining(session), status: 'waiting' }]);
  });

  test('sends from memory and warns when the device is full', async () => {
    await signIn('ann');
    server.offline = true;
    mockDisk.full = true;
    paddle();
    await save();
    expect(pending()[0].onDevice).toBe(false);
    expect(pendingStatus(pending()[0], { signedIn: true, blocked: 'offline' }).message).toContain(
      'keep this page open'
    );
    server.offline = false;
    retryPending();
    await settle();
    expect(server.workouts('ann')).toHaveLength(1);
  });

  test('a session too long for browser storage is not back after a reload once it is safe', async () => {
    await signIn('ann');
    paddle();
    await settle();
    const { setItem } = AsyncStorage;
    AsyncStorage.setItem = async (key, value) => {
      if (key === 'paddleerg-workout' && value.includes('"samples":[{')) throw new Error('Full');
      await setItem(key, value);
    };
    server.offline = true;
    await save();
    expect(workouts().phase).toBe('finished');
    await useWorkoutStore.persist.rehydrate();
    expect(workouts()).toMatchObject({ phase: 'idle', lastSavedSummary: null });
    expect(pending()).toHaveLength(1);
    AsyncStorage.setItem = setItem;
  });

  test('a finished session is stored once and comes back with its samples', async () => {
    paddle(700);
    await settle();
    const stored = JSON.parse(mockMemory.get('paddleerg-workout')!).state;
    expect(stored.samples).toEqual([]);
    await useWorkoutStore.persist.rehydrate();
    expect(workouts().samples).toHaveLength(701);
    expect(workouts().phase).toBe('finished');
  });

  test('saving the same session twice after a reload keeps one workout', async () => {
    await signIn('ann');
    paddle();
    const before = { ...workouts() };
    await save();
    // The reload brought back the state from before Save.
    useWorkoutStore.setState({ ...before, sessionOwner: 'ann' });
    await save();
    expect(workouts().savedTo).toBe('account');
    expect(server.workouts('ann')).toHaveLength(1);
  });

  test('refused sign-in is refreshed once, then asks to sign in', async () => {
    await signIn('ann');
    server.intercept = (method, path) => {
      if (path === '/auth/refresh') return [400, { error: 'Expired', code: 'NotAuthorizedException' }];
      return method === 'PUT' ? [401, { error: 'Sign in', code: 'unauthorized' }] : null;
    };
    useAuthStore.setState((s) => ({ tokens: { ...s.tokens!, username: 'ann' } }));
    paddle();
    await save();
    expect(useAuthStore.getState().tokens).toBeNull();
    expect(pending()).toMatchObject([{ owner: 'ann', status: 'waiting' }]);
    expect(pendingStatus(pending()[0], { signedIn: false, blocked: null }).action).toBe('sign-in');
    server.intercept = null;
    await signIn('ann');
    expect(server.workouts('ann')).toHaveLength(1);
  });
});

describe('signing in and out', () => {
  test('a workout saved while signed out goes to whoever signs in from its summary', async () => {
    paddle();
    await save();
    expect(workouts().savedTo).toBe('sending');
    expect(server.requests).toEqual([]);
    expect(useTrainingStore.getState().efforts).toHaveLength(1);
    await signIn('ann');
    expect(workouts().savedTo).toBe('account');
    expect(server.workouts('ann')).toHaveLength(1);
    expect(useTrainingStore.getState()).toMatchObject({ owner: 'ann', efforts: [{}] });
    expect(useTrainingStore.getState().others.device.efforts).toEqual([]);
  });

  test('one user never sees or sends the workouts of another', async () => {
    await signIn('ann');
    server.offline = true;
    paddle();
    await save();
    await signIn(null);
    expect(workouts()).toMatchObject({ phase: 'idle', lastSavedSummary: null });

    server.offline = false;
    await signIn('ben');
    await useHistoryStore.getState().load();
    expect(useHistoryStore.getState().workouts).toEqual([]);
    expect(server.workouts('ben')).toEqual([]);
    expect(
      server.requests.filter((r) => r.user === 'ben' && r.method === 'PUT' && r.path.startsWith('/api/workouts'))
    ).toEqual([]);
    expect(unclaimedCount(workouts().savedWorkouts, pending(), null)).toBe(0);
    expect(useTrainingStore.getState().efforts).toEqual([]);

    await signIn('ann');
    expect(server.workouts('ann')).toHaveLength(1);
  });

  test('an unsaved session is put away for its owner when someone else signs in', async () => {
    await signIn('ann');
    paddle();
    await signIn('ben');
    expect(workouts().phase).toBe('idle');
    expect(pending()).toMatchObject([{ owner: 'ann' }]);
    expect(server.workouts('ben')).toEqual([]);
    await signIn('ann');
    expect(server.workouts('ann')).toHaveLength(1);
  });
});

describe('workouts already on the device', () => {
  test('are added only on request, once, and leave the device when confirmed', async () => {
    useAccountStore.setState({ live: false });
    for (let i = 0; i < 3; i++) {
      paddle();
      await save();
      workouts().closeSavedSummary();
    }
    useAccountStore.setState({ live: true });
    await signIn('ann');
    expect(server.workouts('ann')).toEqual([]);
    expect(unclaimedCount(workouts().savedWorkouts, pending(), null)).toBe(3);

    server.offline = true;
    const copies = workouts().savedWorkouts;
    await importDeviceWorkouts('ann');
    await settle();
    expect(workouts().savedWorkouts).toEqual([]);
    expect(await mapEntries((e) => e.owner)).toEqual(['ann', 'ann', 'ann']);

    server.offline = false;
    retryPending();
    await settle();
    expect(server.workouts('ann')).toHaveLength(3);
    expect(await mapEntries((e) => e.id)).toEqual([]);
    expect(useTrainingStore.getState().efforts).toHaveLength(3);

    // Another tab can bring the device copies back.
    useWorkoutStore.setState({ savedWorkouts: copies });
    await importDeviceWorkouts('ann');
    await settle();
    expect(server.workouts('ann')).toHaveLength(3);
    expect(workouts().savedWorkouts).toEqual([]);
  });

  test('stay on the device when they cannot be moved safely', async () => {
    useAccountStore.setState({ live: false });
    paddle();
    await save();
    workouts().closeSavedSummary();
    useAccountStore.setState({ live: true });
    server.offline = true;
    await signIn('ann');
    mockDisk.full = true;
    await expect(importDeviceWorkouts('ann')).rejects.toThrow('still on this device');
    expect(workouts().savedWorkouts).toHaveLength(1);
  });
});

describe('history', () => {
  test('lists, adds confirmed workouts, and deletes', async () => {
    await signIn('ann');
    const history = () => useHistoryStore.getState();
    await history().load();
    expect(history()).toMatchObject({ status: 'ready', workouts: [], error: null });
    paddle();
    await save();
    expect(history().workouts).toHaveLength(1);
    const { id } = history().workouts[0];

    server.offline = true;
    await expect(history().remove(id)).rejects.toMatchObject({ kind: 'offline' });
    await history().load();
    expect(history()).toMatchObject({ workouts: [{ id }], error: { kind: 'offline' } });

    server.offline = false;
    await history().remove(id);
    expect(server.workouts('ann')).toEqual([]);
    expect(history().workouts).toEqual([]);
  });

  test('bands on a new device come from the account, without what was deleted there', async () => {
    await signIn('ann');
    paddle();
    await save();
    paddle();
    await save();
    const [[first]] = server.workouts('ann');
    await signIn('ben');
    await server.fetch(`/api/workouts/${first}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer token-ann' },
    });
    await signIn('ann');
    expect(useTrainingStore.getState().efforts).toHaveLength(1);
    await signIn('ben');
    useTrainingStore.setState({ others: {} });
    await signIn('ann');
    expect(useTrainingStore.getState().efforts).toHaveLength(1);
  });
});

describe('with a second tab, or a device that is full', () => {
  test('two tabs that end one session at different points both keep their workout', async () => {
    await signIn('ann');
    paddle(1500);
    const { recording } = workouts();
    await save();
    // The second tab has the session as it was earlier.
    paddle(700);
    useWorkoutStore.setState({ recording });
    await save();
    expect(workouts().savedTo).toBe('account');
    expect(server.workouts('ann').map(([, w]) => w.upload.sampleCount).sort()).toEqual([1501, 701]);
  });

  test('a workout in memory is stored once closing the summary frees the space', async () => {
    paddle();
    mockDisk.full = true;
    await save();
    expect(pending()[0].onDevice).toBe(false);
    mockDisk.full = false;
    workouts().closeSavedSummary();
    await settle();
    expect(pending()[0].onDevice).toBe(true);
    expect(await mapEntries((e) => e.id)).toHaveLength(1);
  });

  test('a workout another tab gave to someone cannot be claimed again', async () => {
    paddle();
    await save();
    workouts().closeSavedSummary();
    const { id } = pending()[0];
    await putEntry({ ...(await getEntry(id))!, owner: 'ann' });
    await signIn('ben');
    await importDeviceWorkouts('ben');
    await settle();
    expect(server.workouts('ben')).toEqual([]);
    expect(pending()).toMatchObject([{ id, owner: 'ann' }]);
    expect((await getEntry(id))?.owner).toBe('ann');
    expect(useTrainingStore.getState()).toMatchObject({ owner: 'ben', efforts: [] });
  });

  test('importing leaves nothing in the bands of the device for the next user', async () => {
    useAccountStore.setState({ live: false });
    for (let i = 0; i < 3; i++) {
      paddle();
      await save();
      workouts().closeSavedSummary();
    }
    useAccountStore.setState({ live: true });
    await signIn('ann');
    await importDeviceWorkouts('ann');
    await settle();
    expect(useTrainingStore.getState().efforts).toHaveLength(3);
    expect(useTrainingStore.getState().others.device.efforts).toEqual([]);
  });
});

describe('deleting a workout that is still waiting', () => {
  const saveWithoutConfirmation = async () => {
    await signIn('ann');
    paddle();
    server.intercept = (_m, path) => (path.endsWith('/complete') ? 'drop' : null);
    await save();
    server.intercept = null;
    return pending()[0].id;
  };

  test('is refused while the server may have it and cannot be asked', async () => {
    const id = await saveWithoutConfirmation();
    server.offline = true;
    await expect(deleteWorkout(id, 'ann')).rejects.toMatchObject({ kind: 'offline' });
    expect(pending()).toHaveLength(1);
    expect(useTrainingStore.getState().efforts).toHaveLength(1);
  });

  test('closes its summary, so it does not come back', async () => {
    const id = await saveWithoutConfirmation();
    await deleteWorkout(id, 'ann');
    expect(workouts().phase).toBe('idle');
    await signIn(null);
    await signIn('ann');
    expect(pending()).toEqual([]);
    expect(server.workouts('ann')).toEqual([]);
    expect(useTrainingStore.getState().efforts).toEqual([]);
  });

  test('is not sent again while the server deletes it', async () => {
    const id = await saveWithoutConfirmation();
    const { fetch } = server;
    let release = () => {};
    server.fetch = async (url, init) => {
      const res = await fetch(url, init);
      if (init?.method === 'DELETE') await new Promise<void>((resolve) => (release = resolve));
      return res;
    };
    const deleted = deleteWorkout(id, 'ann');
    await settle();
    retryPending();
    await settle();
    release();
    await deleted;
    await settle();
    expect(pending()).toEqual([]);
    expect(server.workouts('ann')).toEqual([]);
  });

  test('is refused during the upload', async () => {
    const id = await saveWithoutConfirmation();
    usePendingStore.setState((s) => ({ pending: s.pending.map((p) => ({ ...p, status: 'sending' })) }));
    await expect(deleteWorkout(id, 'ann')).rejects.toMatchObject({ kind: 'retry' });
    expect(pending()).toHaveLength(1);
  });

  test('an upload does not bring back what another tab deletes', async () => {
    await signIn('ann');
    paddle();
    let id = '';
    server.intercept = (method, path) => {
      if (method !== 'PUT' || !path.includes('/samples/')) return null;
      id = pending()[0].id;
      mockMemory.delete(`paddleerg-outbox:${id}`);
      return [404, { error: 'Not found', code: 'not_found' }];
    };
    await save();
    workouts().closeSavedSummary();
    server.intercept = null;
    retryPending();
    await settle();
    expect(pending()).toEqual([]);
    expect(server.workouts('ann')).toEqual([]);
  });
});

test('a workout confirmed while the list loads stays in the list', async () => {
  await signIn('ann');
  const { fetch } = server;
  let release = () => {};
  server.fetch = async (url, init) => {
    const res = await fetch(url, init);
    if (url.includes('/workouts?')) await new Promise<void>((resolve) => (release = resolve));
    return res;
  };
  const loading = useHistoryStore.getState().load();
  await settle();
  paddle();
  await save();
  expect(useHistoryStore.getState().workouts).toHaveLength(1);
  release();
  await loading;
  expect(useHistoryStore.getState().workouts).toHaveLength(1);
});
