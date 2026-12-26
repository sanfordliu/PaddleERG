import { AuthApiError } from '@/src/auth/api';
import { useAuthStore } from '@/src/store/authStore';

const mockRefresh = jest.fn();
jest.mock('@/src/auth/api', () => ({
  ...jest.requireActual('@/src/auth/api'),
  refreshAuthTokens: (...args: unknown[]) => mockRefresh(...args),
  signOutRemote: async () => {},
}));
const mockStored = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockStored.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockStored.set(key, value),
  deleteItemAsync: async (key: string) => void mockStored.delete(key),
}));

const auth = () => useAuthStore.getState();
const tokens = (accessToken: string, secondsLeft: number, sub = 'ann') => ({
  accessToken,
  idToken: '',
  refreshToken: `refresh-${sub}`,
  username: sub,
  sub,
  expiresAt: Date.now() / 1000 + secondsLeft,
});

beforeEach(() => {
  mockRefresh.mockReset();
  mockStored.clear();
});

test('uses a fresh token as it is, and never gives it out for another user', async () => {
  useAuthStore.setState({ tokens: tokens('a', 3600) });
  expect(await auth().accessTokenFor('ann')).toBe('a');
  expect(await auth().accessTokenFor('ben')).toBeNull();
  expect(mockRefresh).not.toHaveBeenCalled();
});

test('refreshes an old token once for every request that is waiting', async () => {
  useAuthStore.setState({ tokens: tokens('old', 10) });
  mockRefresh.mockResolvedValue(tokens('new', 3600));
  const all = await Promise.all([1, 2, 3].map(() => auth().accessTokenFor('ann')));
  expect(all).toEqual(['new', 'new', 'new']);
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(mockStored.get('paddleerg-auth-tokens')).toContain('new');
});

test('signs out when the sign-in was refused, but not when the server is unreachable', async () => {
  useAuthStore.setState({ tokens: tokens('old', 10) });
  mockRefresh.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await expect(auth().accessTokenFor('ann')).rejects.toThrow('Failed to fetch');
  expect(auth().tokens).not.toBeNull();

  mockRefresh.mockRejectedValueOnce(new AuthApiError('Expired', 400, 'NotAuthorizedException'));
  expect(await auth().accessTokenFor('ann')).toBeNull();
  expect(auth().tokens).toBeNull();
});

test('a refresh that ends after sign-out does not sign the user in again', async () => {
  useAuthStore.setState({ tokens: tokens('old', 10) });
  let finish: (value: unknown) => void = () => {};
  mockRefresh.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const token = auth().accessTokenFor('ann');
  await auth().logout();
  finish(tokens('new', 3600));
  expect(await token).toBeNull();
  expect(auth().tokens).toBeNull();
  expect(mockStored.size).toBe(0);
});
