const mockStored = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockStored.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockStored.set(key, value),
  deleteItemAsync: async (key: string) => void mockStored.delete(key),
}));

const mockImport = jest.fn();
const mockFetchMe = jest.fn();
const mockConfig = jest.fn();
const mockPassword = jest.fn();
const mockClaim = jest.fn();
const mockRefreshSession = jest.fn();
jest.mock('@/src/auth/api', () => ({
  ...jest.requireActual('@/src/auth/api'),
  importAuthSession: (...args: unknown[]) => mockImport(...args),
  fetchAuthMe: (...args: unknown[]) => mockFetchMe(...args),
  fetchAuthConfig: (...args: unknown[]) => mockConfig(...args),
  signInWithPassword: (...args: unknown[]) => mockPassword(...args),
  claimAuthSession: (...args: unknown[]) => mockClaim(...args),
  refreshSession: (...args: unknown[]) => mockRefreshSession(...args),
  signOutRemote: async () => {},
}));

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  };
}

import { Platform } from 'react-native';
import {
  currentUserId,
  ensureWebSessionFresh,
  signedInEmail,
  useAuthStore,
} from '@/src/store/authStore';

const session = { userId: 'u1', email: 'a@b.c', accessTokenExpiresAt: Date.now() + 3_600_000 };
const legacy = {
  accessToken: 'a',
  idToken: '',
  refreshToken: 'r',
  username: 'ann',
  sub: 'u1',
  email: 'a@b.c',
  expiresAt: Date.now() / 1000 + 3600,
};

describe('web auth store', () => {
  const { OS } = Platform;
  const original = { local: globalThis.localStorage, session: globalThis.sessionStorage };

  beforeEach(() => {
    Platform.OS = 'web';
    Object.assign(globalThis, { localStorage: memoryStorage(), sessionStorage: memoryStorage() });
    localStorage.clear();
    sessionStorage.clear();
    mockImport.mockReset();
    mockFetchMe.mockReset();
    mockConfig.mockReset();
    mockPassword.mockReset();
    mockClaim.mockReset();
    mockRefreshSession.mockReset();
    mockConfig.mockResolvedValue({
      configured: true,
      methods: { email: true, google: false, apple: false, passkey: true },
    });
    useAuthStore.setState({
      tokens: null,
      sessionUser: null,
      config: null,
      hydrated: false,
      tokensLoaded: false,
      status: null,
      error: null,
    });
  });

  afterEach(() => {
    Platform.OS = OS;
    Object.assign(globalThis, { localStorage: original.local, sessionStorage: original.session });
  });

  test('hydrates a stored session and imports leftover tokens', async () => {
    localStorage.setItem('paddleerg-session-user', JSON.stringify(session));
    mockFetchMe.mockResolvedValue(session);
    await useAuthStore.getState().hydrate();
    expect(currentUserId()).toBe('u1');
    expect(signedInEmail()).toBe('a@b.c');
    expect(useAuthStore.getState().tokens).toBeNull();

    useAuthStore.setState({ tokensLoaded: false, sessionUser: null, hydrated: false });
    localStorage.setItem('paddleerg-auth-tokens', JSON.stringify(legacy));
    mockImport.mockResolvedValue(session);
    await useAuthStore.getState().hydrate();
    expect(mockImport).toHaveBeenCalled();
    expect(localStorage.getItem('paddleerg-auth-tokens')).toBeNull();
  });

  test('falls back when import or the session check fails', async () => {
    localStorage.setItem('paddleerg-auth-tokens', JSON.stringify(legacy));
    localStorage.setItem('paddleerg-session-user', JSON.stringify(session));
    mockImport.mockRejectedValue(new Error('import failed'));
    mockFetchMe.mockResolvedValue(null);
    await useAuthStore.getState().hydrate();
    expect(useAuthStore.getState().sessionUser?.userId).toBe('u1');

    useAuthStore.setState({ tokensLoaded: false, sessionUser: null });
    localStorage.removeItem('paddleerg-auth-tokens');
    localStorage.setItem('paddleerg-session-user', '{');
    mockFetchMe.mockRejectedValue(new Error('down'));
    mockConfig.mockRejectedValue(new Error('down'));
    await useAuthStore.getState().hydrate();
    expect(useAuthStore.getState().sessionUser).toBeNull();
    expect(useAuthStore.getState().config?.configured).toBe(false);
  });

  test('web sign-in stores the session user and social claim needs a start', async () => {
    mockPassword.mockResolvedValue({
      status: 'signed_in',
      user: session,
    });
    await useAuthStore.getState().signInPassword('a@b.c', 'Abcdefg1');
    expect(useAuthStore.getState().sessionUser?.userId).toBe('u1');
    expect(await useAuthStore.getState().accessTokenFor('u1')).toBeNull();

    sessionStorage.removeItem('paddleerg-oauth-pending');
    await expect(useAuthStore.getState().completeSocialSession('sid')).rejects.toThrow(/Start sign-in/);
    useAuthStore.getState().beginSocial('Google');
    mockClaim.mockResolvedValue(session);
    await useAuthStore.getState().completeSocialSession('sid');
    expect(useAuthStore.getState().sessionUser?.email).toBe('a@b.c');
  });

  test('refreshes an expiring web session and signs out', async () => {
    useAuthStore.setState({
      sessionUser: { ...session, accessTokenExpiresAt: Date.now() - 1000 },
      tokensLoaded: true,
    });
    mockRefreshSession.mockResolvedValue(session);
    await ensureWebSessionFresh();
    expect(mockRefreshSession).toHaveBeenCalled();
    expect(useAuthStore.getState().sessionUser?.userId).toBe('u1');

    useAuthStore.setState({ sessionUser: session });
    await ensureWebSessionFresh();
    localStorage.setItem('paddleerg-remembered-email', 'a@b.c');
    await useAuthStore.getState().logout();
    expect(useAuthStore.getState().sessionUser).toBeNull();
    expect(currentUserId()).toBeNull();
    expect(signedInEmail()).toBeNull();
    expect(localStorage.getItem('paddleerg-remembered-email')).toBeNull();
  });
});
