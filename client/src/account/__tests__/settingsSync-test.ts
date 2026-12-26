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

test('retries on the next visit after the server was unreachable', async () => {
  server.offline = true;
  await syncAccountDocuments('u1');
  expect(server.requests.every((r) => r.method === 'GET')).toBe(true);

  resetDocumentSync();
  server.offline = false;
  await syncAccountDocuments('u1');
  expect(server.requests.some((r) => r.path === '/api/settings' && r.method === 'GET')).toBe(true);
});