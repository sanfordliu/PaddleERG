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
jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));

const mockGetStrava = jest.fn();
const mockClearStrava = jest.fn();
const mockUploadStrava = jest.fn();
jest.mock('@/src/account/api', () => {
  const actual = jest.requireActual('@/src/account/api') as typeof import('@/src/account/api');
  return {
    ...actual,
    accountApi: {
      ...actual.accountApi,
      getStrava: (...args: unknown[]) => mockGetStrava(...args),
      clearStrava: (...args: unknown[]) => mockClearStrava(...args),
      uploadStrava: (...args: unknown[]) => mockUploadStrava(...args),
    },
  };
});
jest.mock('@/src/account/settingsSync', () => ({
  pushSettingsIfLive: jest.fn(),
}));
const mockRedeem = jest.fn();
const mockRefresh = jest.fn();
const mockUpload = jest.fn();
const mockPoll = jest.fn();
jest.mock('@/src/strava/api', () => ({
  redeemSession: (...args: unknown[]) => mockRedeem(...args),
  refreshTokens: (...args: unknown[]) => mockRefresh(...args),
  uploadActivity: (...args: unknown[]) => mockUpload(...args),
  pollUpload: (...args: unknown[]) => mockPoll(...args),
}));

import { Platform } from 'react-native';
import { AccountRequestError } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { useAuthStore } from '@/src/store/authStore';
import { stravaReady, useStravaStore } from '@/src/store/stravaStore';

const tokens = {
  access_token: 'a',
  refresh_token: 'r',
  expires_at: Math.floor(Date.now() / 1000) + 3600,
};

const workout = {
  name: 'Morning',
  startedAt: 1,
  endedAt: 2,
  metrics: {},
  samples: [],
};

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  };
}

describe('web Strava store', () => {
  const { OS } = Platform;
  const originalStorage = globalThis.localStorage;

  beforeEach(() => {
    Platform.OS = 'web';
    Object.assign(globalThis, { localStorage: memoryStorage() });
    localStorage.clear();
    mockGetStrava.mockReset();
    mockClearStrava.mockReset();
    mockUploadStrava.mockReset();
    mockRedeem.mockReset();
    mockRefresh.mockReset();
    mockUpload.mockReset();
    mockPoll.mockReset();
    useAccountStore.setState({ live: true, checked: true });
    useAuthStore.setState({
      tokens: null,
      sessionUser: { userId: 'u1', email: 'a@b.c', accessTokenExpiresAt: Date.now() + 3_600_000 },
      tokensLoaded: true,
    });
    useStravaStore.setState({
      tokens: null,
      serverConnected: false,
      sportType: 'StandUpPaddling',
      status: null,
    });
    globalThis.fetch = jest.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    Platform.OS = OS;
    Object.assign(globalThis, { localStorage: originalStorage });
  });

  test('hydrates a live account connection and keeps local tokens when the server is down', async () => {
    localStorage.setItem('paddleerg-strava-tokens', JSON.stringify(tokens));
    localStorage.setItem('paddleerg-sport-type', 'not-a-sport');
    mockGetStrava.mockResolvedValueOnce({ connected: true });
    await useStravaStore.getState().hydrate();
    expect(useStravaStore.getState().serverConnected).toBe(true);
    expect(useStravaStore.getState().tokens).toBeNull();
    expect(useStravaStore.getState().sportType).toBe('StandUpPaddling');
    expect(stravaReady()).toBe(true);

    useStravaStore.setState({ tokens: null, serverConnected: false });
    localStorage.setItem('paddleerg-strava-tokens', '{');
    mockGetStrava.mockRejectedValueOnce(new Error('offline'));
    await useStravaStore.getState().hydrate();
    expect(useStravaStore.getState().tokens).toBeNull();
    expect(useStravaStore.getState().serverConnected).toBe(false);
  });

  test('imports a web OAuth session and finishes a server connect', async () => {
    (globalThis.fetch as jest.Mock).mockResolvedValueOnce({ ok: true });
    await useStravaStore.getState().completeOAuthSession('sid');
    expect(useStravaStore.getState().serverConnected).toBe(true);

    (globalThis.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => 'nope',
    });
    await expect(useStravaStore.getState().completeOAuthSession('sid')).rejects.toThrow(/import failed/);

    useAuthStore.setState({ tokensLoaded: false });
    useAccountStore.setState({ checked: false, live: true });
    const hydrate = jest.spyOn(useAuthStore.getState(), 'hydrate').mockResolvedValue();
    const check = jest.spyOn(useAccountStore.getState(), 'check').mockResolvedValue();
    mockGetStrava.mockResolvedValueOnce({ connected: true });
    await useStravaStore.getState().completeServerConnect();
    expect(hydrate).toHaveBeenCalled();
    expect(check).toHaveBeenCalled();
    expect(useStravaStore.getState().status).toBe('Connected to Strava');

    useAuthStore.setState({ sessionUser: null, tokensLoaded: true });
    useAccountStore.setState({ checked: true, live: true });
    await expect(useStravaStore.getState().completeServerConnect()).rejects.toThrow(/Sign in/);

    useAuthStore.setState({
      sessionUser: { userId: 'u1', email: null, accessTokenExpiresAt: null },
    });
    mockGetStrava.mockResolvedValueOnce({ connected: false });
    await expect(useStravaStore.getState().completeServerConnect()).rejects.toThrow(/not saved/);
  });

  test('uploads through the account and clears a server connection on logout', async () => {
    useStravaStore.setState({ serverConnected: true });
    mockUploadStrava.mockResolvedValueOnce({ activity_id: null, status: 'processing' });
    await expect(useStravaStore.getState().shareWorkout(workout)).resolves.toBeNull();
    expect(useStravaStore.getState().status).toContain('processing');

    mockUploadStrava.mockRejectedValueOnce('busy');
    await expect(useStravaStore.getState().shareWorkout(workout)).rejects.toBe('busy');
    expect(useStravaStore.getState().status).toContain('busy');

    mockClearStrava.mockRejectedValueOnce(new AccountRequestError('offline', 'offline'));
    await useStravaStore.getState().logout();
    expect(useStravaStore.getState().serverConnected).toBe(false);

    useStravaStore.setState({ serverConnected: true });
    mockClearStrava.mockRejectedValueOnce(new Error('boom'));
    await expect(useStravaStore.getState().logout()).rejects.toThrow('boom');
  });

  test('records upload errors from the device token path', async () => {
    useAccountStore.setState({ live: false });
    useStravaStore.setState({ tokens });
    mockUpload.mockResolvedValue({ id: 1, status: 'ready', activity_id: null });
    mockPoll.mockResolvedValueOnce({ activity_id: null, status: 'error', error: 'rejected' });
    await expect(useStravaStore.getState().shareWorkout({ ...workout, name: 'Stand Up Paddling · Morning' })).rejects.toThrow(
      'rejected'
    );
    expect(useStravaStore.getState().status).toBe('Upload error: rejected');

    mockPoll.mockResolvedValueOnce({ activity_id: null, status: 'timeout' });
    await expect(useStravaStore.getState().shareWorkout(workout)).resolves.toBeNull();
    expect(useStravaStore.getState().status).toContain('timeout');

    mockUpload.mockRejectedValueOnce('offline');
    await expect(useStravaStore.getState().shareWorkout(workout)).rejects.toBe('offline');
  });

  test('stores web tokens locally when the account is not live', async () => {
    useAccountStore.setState({ live: false });
    mockRedeem.mockResolvedValue(tokens);
    await useStravaStore.getState().completeOAuthSession('sid');
    expect(localStorage.getItem('paddleerg-strava-tokens')).toContain('a');
    useStravaStore.getState().setSportType('Rowing', { skipAccount: true });
    expect(localStorage.getItem('paddleerg-sport-type')).toBe('Rowing');
    await useStravaStore.getState().hydrate();
    expect(useStravaStore.getState().tokens?.access_token).toBe('a');
    await useStravaStore.getState().logout();
    expect(localStorage.getItem('paddleerg-strava-tokens')).toBeNull();
  });
});
