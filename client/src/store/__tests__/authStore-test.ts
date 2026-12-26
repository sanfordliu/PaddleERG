import { Platform } from 'react-native';
import { AuthApiError } from '@/src/auth/api';
import { useAuthStore } from '@/src/store/authStore';

const mockRefresh = jest.fn();
const mockFetchMe = jest.fn();
const mockImport = jest.fn();
jest.mock('@/src/auth/api', () => ({
  ...jest.requireActual('@/src/auth/api'),
  refreshAuthTokens: (...args: unknown[]) => mockRefresh(...args),
  fetchAuthMe: (...args: unknown[]) => mockFetchMe(...args),
  importAuthSession: (...args: unknown[]) => mockImport(...args),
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
  mockFetchMe.mockReset();
  mockImport.mockReset();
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

describe('on the web', () => {
  const fakeStorage = (full = false) => {
    const items = new Map<string, string>();
    return {
      items,
      getItem: (key: string) => items.get(key) ?? null,
      removeItem: (key: string) => void items.delete(key),
      setItem(key: string, value: string) {
        if (full) throw new Error('exceeded the quota');
        items.set(key, value);
      },
    };
  };
  const { OS } = Platform;
  const original = { local: globalThis.localStorage, session: globalThis.sessionStorage };
  const use = (local: unknown, session: unknown) =>
    Object.assign(globalThis, { localStorage: local, sessionStorage: session });

  beforeEach(() => {
    Platform.OS = 'web';
  });
  afterEach(() => {
    Platform.OS = OS;
    use(original.local, original.session);
  });

  test('does not return bearer tokens and imports legacy storage into a session', async () => {
    const [local, session] = [fakeStorage(), fakeStorage()];
    local.items.set('paddleerg-auth-tokens', JSON.stringify(tokens('legacy', 3600)));
    use(local, session);
    mockImport.mockResolvedValue({ userId: 'ann', email: 'a@b.c' });

    useAuthStore.setState({ sessionUser: null, tokens: null, tokensLoaded: false });
    await auth().hydrate();
    expect(mockImport).toHaveBeenCalled();
    expect(auth().sessionUser?.userId).toBe('ann');
    expect(await auth().accessTokenFor('ann')).toBeNull();
    expect(local.items.has('paddleerg-auth-tokens')).toBe(false);
  });
});