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
const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockSecure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockSecure.set(key, value),
  deleteItemAsync: async (key: string) => void mockSecure.delete(key),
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
jest.mock('@/src/account/settingsSync', () => ({
  pushSettingsIfLive: jest.fn(),
}));

import { useAccountStore } from '@/src/account/accountStore';
import { useAuthStore } from '@/src/store/authStore';
import { stravaReady, useStravaStore } from '@/src/store/stravaStore';

const tokens = {
  access_token: 'a',
  refresh_token: 'r',
  expires_at: Math.floor(Date.now() / 1000) + 3600,
};

beforeEach(() => {
  mockMemory.clear();
  mockSecure.clear();
  mockRedeem.mockReset();
  mockRefresh.mockReset();
  mockUpload.mockReset();
  mockPoll.mockReset();
  useAccountStore.setState({ live: false, checked: true });
  useAuthStore.setState({ tokens: null, sessionUser: null, tokensLoaded: true });
  useStravaStore.setState({
    tokens: null,
    serverConnected: false,
    sportType: 'StandUpPaddling',
    status: null,
  });
});

test('hydrates local tokens and sport, then reports ready', async () => {
  mockSecure.set('paddleerg-strava-tokens', JSON.stringify(tokens));
  mockSecure.set('paddleerg-sport-type', 'Kayaking');
  await useStravaStore.getState().hydrate();
  expect(useStravaStore.getState().tokens?.access_token).toBe('a');
  expect(useStravaStore.getState().sportType).toBe('Kayaking');
  expect(stravaReady()).toBe(true);
});

test('OAuth start returns an authorize URL and a finished session stores tokens', async () => {
  expect(useStravaStore.getState().beginOAuth()).toContain('/strava/authorize');
  mockRedeem.mockResolvedValue(tokens);
  await useStravaStore.getState().completeOAuthSession('sid');
  expect(useStravaStore.getState().status).toBe('Connected to Strava');
  expect(mockSecure.get('paddleerg-strava-tokens')).toContain('a');
});

test('share uploads with a refreshed token and records the activity id', async () => {
  useStravaStore.setState({
    tokens: { ...tokens, expires_at: Math.floor(Date.now() / 1000) - 10 },
  });
  mockRefresh.mockResolvedValue({ ...tokens, access_token: 'fresh' });
  mockUpload.mockResolvedValue({ id: 1, status: 'ready', activity_id: null });
  mockPoll.mockResolvedValue({ activity_id: 77, status: 'ready' });
  const id = await useStravaStore.getState().shareWorkout({
    name: 'Morning',
    startedAt: 1,
    endedAt: 2,
    metrics: {},
    samples: [],
    sportType: 'Kayaking',
  });
  expect(id).toBe(77);
  expect(useStravaStore.getState().status).toContain('77');
});

test('logout clears the local connection', async () => {
  useStravaStore.setState({ tokens, status: 'Connected to Strava' });
  await useStravaStore.getState().logout();
  expect(useStravaStore.getState().tokens).toBeNull();
  useStravaStore.getState().setStatus('x');
  useStravaStore.getState().clearStatus();
  expect(useStravaStore.getState().status).toBeNull();
  useStravaStore.getState().setSportType('Rowing');
  expect(useStravaStore.getState().sportType).toBe('Rowing');
});
