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
jest.mock('@/src/ble/adapter', () => ({
  getBleAdapter: () => ({ stopAutoReconnect: () => {}, getRememberedDeviceInfo: () => null }),
  getHrBleAdapter: () => ({ stopAutoReconnect: () => {}, getRememberedDeviceInfo: () => null }),
}));

import { useAccountStore } from '@/src/account/accountStore';
import { resetDocumentSync, syncAccountDocuments } from '@/src/account/settingsSync';
import { useAthleteStore } from '@/src/store/athleteStore';
import { useAuthStore } from '@/src/store/authStore';
import { useLayoutStore } from '@/src/store/layoutStore';
import { useSharePreferenceStore } from '@/src/store/sharePreferenceStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import { createFakeServer } from './fakeServer';

let server = createFakeServer();

beforeAll(async () => {
  globalThis.fetch = ((url: string, init?: RequestInit) => server.fetch(url, init)) as typeof fetch;
  await Promise.all([
    useAccountStore.persist.rehydrate(),
    useAthleteStore.persist.rehydrate(),
    useLayoutStore.persist.rehydrate(),
  ]);
});

beforeEach(() => {
  server = createFakeServer();
  resetDocumentSync();
  useAccountStore.setState({ live: true, checked: true });
  useSharePreferenceStore.setState({ shareOnSave: true });
  useAuthStore.setState({
    tokens: {
      accessToken: 'token-u1',
      idToken: '',
      refreshToken: 'r',
      expiresAt: Date.now() / 1000 + 3600,
      sub: 'u1',
    },
    sessionUser: null,
  });
  server.requests.length = 0;
});

test('pushes local settings and profile when the account has none', async () => {
  await syncAccountDocuments('u1');
  expect(server.requests).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ method: 'GET', path: '/api/settings' }),
      expect.objectContaining({ method: 'PUT', path: '/api/settings', user: 'u1' }),
      expect.objectContaining({ method: 'PUT', path: '/api/profile', user: 'u1' }),
    ])
  );
});

test('does nothing when storage is off or the user is signed out', async () => {
  useAccountStore.setState({ live: false });
  await syncAccountDocuments('u1');
  expect(server.requests).toEqual([]);

  useAccountStore.setState({ live: true });
  useAuthStore.setState({ tokens: null });
  await syncAccountDocuments('u1');
  expect(server.requests).toEqual([]);
});

test('pulls account settings over local defaults when the server is newer', async () => {
  await syncAccountDocuments('u1');
  server.requests.length = 0;
  resetDocumentSync();
  server.intercept = (method, path) => {
    if (method === 'GET' && path === '/api/settings') {
      return [
        200,
        {
          version: 2,
          updatedAt: Date.now(),
          data: { shareOnSave: false, stravaSportType: 'Rowing' },
        },
      ];
    }
    return null;
  };
  await syncAccountDocuments('u1');
  expect(useSharePreferenceStore.getState().shareOnSave).toBe(false);
  server.intercept = null;
});

test('profile sync records measured and age max heart rate sources', async () => {
  const athlete = useAthleteStore.getState();
  useAthleteStore.setState({
    profile: { ...athlete.profile, birthYear: null },
    hrZones: { ...athlete.hrZones, maxHr: null },
  });
  useTrainingStore.setState({
    bands: { ...useTrainingStore.getState().bands, maxHr: { value: 188, evidenceAt: 1 } },
  });
  await syncAccountDocuments('u1');
  const measured = await server.fetch('/api/profile', {
    headers: { Authorization: 'Bearer token-u1' },
  });
  expect(JSON.parse(await measured.text()).data.profile.maxHeartRate).toEqual(
    expect.objectContaining({ source: 'measured' })
  );

  resetDocumentSync();
  const { maxHr: _removed, ...withoutMaxHr } = useTrainingStore.getState().bands;
  useTrainingStore.setState({ bands: withoutMaxHr });
  useAthleteStore.setState({
    profile: { ...useAthleteStore.getState().profile, birthYear: 1990 },
  });
  server.intercept = (method, path) => {
    if (method === 'GET' && path === '/api/training') return [200, null];
    if (method === 'GET' && path === '/api/profile') return [200, null];
    return null;
  };
  server.requests.length = 0;
  await syncAccountDocuments('u1');
  server.intercept = null;
  const aged = await server.fetch('/api/profile', {
    headers: { Authorization: 'Bearer token-u1' },
  });
  expect(JSON.parse(await aged.text()).data.profile.maxHeartRate).toEqual(
    expect.objectContaining({ source: 'age' })
  );
});

test('retries on the next visit after the server was unreachable', async () => {
  server.offline = true;
  await syncAccountDocuments('u1');
  expect(server.requests.every((r) => r.method === 'GET')).toBe(true);

  resetDocumentSync();
  server.offline = false;
  await syncAccountDocuments('u1');
  expect(server.requests.some((r) => r.path === '/api/settings' && r.method === 'GET')).toBe(true);
});

test('keeps local documents when the server version is already known', async () => {
  await syncAccountDocuments('u1');
  server.requests.length = 0;
  await syncAccountDocuments('u1');
  expect(server.requests.filter((r) => r.method === 'PUT')).toEqual([]);
});