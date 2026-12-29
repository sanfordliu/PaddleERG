import { Platform } from 'react-native';
import { AuthApiError } from '@/src/auth/api';
import { useAuthStore } from '@/src/store/authStore';

const mockRefresh = jest.fn();
const mockFetchMe = jest.fn();
const mockImport = jest.fn();
const mockSignInPassword = jest.fn();
const mockStartPasskeyRegistration = jest.fn();
const mockCompletePasskeyRegistration = jest.fn();
const mockListPasskeys = jest.fn();
const mockRevokePasskey = jest.fn();
const mockCreatePasskey = jest.fn();
const mockStartPasskeySignIn = jest.fn();
const mockCompletePasskeySignIn = jest.fn();
const mockGetPasskey = jest.fn();
jest.mock('@/src/auth/api', () => ({
  ...jest.requireActual('@/src/auth/api'),
  refreshAuthTokens: (...args: unknown[]) => mockRefresh(...args),
  fetchAuthMe: (...args: unknown[]) => mockFetchMe(...args),
  importAuthSession: (...args: unknown[]) => mockImport(...args),
  signInWithPassword: (...args: unknown[]) => mockSignInPassword(...args),
  startPasskeyRegistration: (...args: unknown[]) => mockStartPasskeyRegistration(...args),
  completePasskeyRegistration: (...args: unknown[]) => mockCompletePasskeyRegistration(...args),
  listPasskeys: (...args: unknown[]) => mockListPasskeys(...args),
  revokePasskey: (...args: unknown[]) => mockRevokePasskey(...args),
  startPasskeySignIn: (...args: unknown[]) => mockStartPasskeySignIn(...args),
  completePasskeySignIn: (...args: unknown[]) => mockCompletePasskeySignIn(...args),
  signOutRemote: async () => {},
}));
const mockProbe = jest.fn();
jest.mock('@/src/auth/webauthn', () => ({
  ...jest.requireActual('@/src/auth/webauthn'),
  createPasskey: (...args: unknown[]) => mockCreatePasskey(...args),
  getPasskey: (...args: unknown[]) => mockGetPasskey(...args),
  probeDiscoverablePasskeyUsername: (...args: unknown[]) => mockProbe(...args),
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
  mockSignInPassword.mockReset();
  mockStartPasskeyRegistration.mockReset();
  mockCompletePasskeyRegistration.mockReset();
  mockListPasskeys.mockReset();
  mockRevokePasskey.mockReset();
  mockCreatePasskey.mockReset();
  mockStartPasskeySignIn.mockReset();
  mockCompletePasskeySignIn.mockReset();
  mockGetPasskey.mockReset();
  mockProbe.mockReset();
  mockStored.clear();
  useAuthStore.setState({
    tokens: null,
    sessionUser: null,
    status: null,
    error: null,
  });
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

test('password sign-in does not leave a leftover Signed in status', async () => {
  mockSignInPassword.mockResolvedValue({
    status: 'signed_in',
    tokens: tokens('a', 3600),
  });
  await auth().signInPassword('a@b.c', 'Abcdefg1');
  expect(auth().tokens?.accessToken).toBe('a');
  expect(auth().status).toBeNull();
});

test('passkey sign-in explains when the account has no passkey', async () => {
  mockStartPasskeySignIn.mockResolvedValue({
    status: 'challenge',
    challengeName: 'SELECT_CHALLENGE',
    session: 'sess',
    challengeParameters: {},
    availableChallenges: ['PASSWORD_SRP', 'PASSWORD', 'EMAIL_OTP'],
  });
  await expect(auth().signInPasskey('a@b.c')).rejects.toThrow(
    'This account has no passkey yet. Sign in another way, then add a passkey.'
  );
  expect(auth().error).toBe(
    'This account has no passkey yet. Sign in another way, then add a passkey.'
  );
  expect(mockGetPasskey).not.toHaveBeenCalled();
});

test('passkey sign-in probes only when no typed or remembered email exists', async () => {
  mockProbe.mockResolvedValue('54a844a8-40b1-70c7-ead4-618fd22124c2');
  mockStartPasskeySignIn.mockResolvedValue({
    status: 'challenge',
    challengeName: 'WEB_AUTHN',
    session: 'sess',
    challengeParameters: { CREDENTIAL_REQUEST_OPTIONS: '{"challenge":"abc"}' },
  });
  mockGetPasskey.mockResolvedValue({ id: 'cred' });
  mockCompletePasskeySignIn.mockResolvedValue({
    status: 'signed_in',
    tokens: { ...tokens('a', 3600), email: 'a@b.c' },
  });

  await auth().signInPasskey('a@b.c');
  expect(mockProbe).not.toHaveBeenCalled();
  expect(mockStartPasskeySignIn).toHaveBeenCalledWith('a@b.c');
  expect(mockCompletePasskeySignIn).toHaveBeenCalledWith('a@b.c', 'sess', { id: 'cred' });
  expect(mockStored.get('paddleerg-remembered-email')).toBe('a@b.c');

  mockStartPasskeySignIn.mockClear();
  mockCompletePasskeySignIn.mockClear();
  mockProbe.mockClear();
  useAuthStore.setState({ tokens: null, sessionUser: null });
  await auth().signInPasskey('');
  expect(mockProbe).not.toHaveBeenCalled();
  expect(mockStartPasskeySignIn).toHaveBeenCalledWith('a@b.c');

  mockStored.delete('paddleerg-remembered-email');
  mockStartPasskeySignIn.mockClear();
  await auth().signInPasskey('');
  expect(mockProbe).toHaveBeenCalled();
  expect(mockStartPasskeySignIn).toHaveBeenCalledWith('54a844a8-40b1-70c7-ead4-618fd22124c2');
});

test('passkey sign-in keeps a missing-options error for WEB_AUTHN', async () => {
  mockStartPasskeySignIn.mockResolvedValue({
    status: 'challenge',
    challengeName: 'WEB_AUTHN',
    session: 'sess',
    challengeParameters: {},
  });
  await expect(auth().signInPasskey('a@b.c')).rejects.toThrow(
    'Cognito did not return passkey request options'
  );
  expect(auth().error).toBe('Cognito did not return passkey request options');
  expect(mockGetPasskey).not.toHaveBeenCalled();
});

test('registers a passkey with the native access token', async () => {
  useAuthStore.setState({ tokens: tokens('a', 3600) });
  mockStartPasskeyRegistration.mockResolvedValue({ challenge: 'x' });
  mockCreatePasskey.mockResolvedValue({ id: 'cred' });
  mockCompletePasskeyRegistration.mockResolvedValue(undefined);
  await auth().registerPasskey();
  expect(mockStartPasskeyRegistration).toHaveBeenCalledWith('a');
  expect(mockCompletePasskeyRegistration).toHaveBeenCalledWith('a', { id: 'cred' });
  expect(auth().status).toBe('Passkey added. You can use it the next time you sign in.');
});

test('lists and revokes passkeys with the native access token', async () => {
  useAuthStore.setState({ tokens: tokens('a', 3600) });
  mockListPasskeys.mockResolvedValue([
    { credentialId: 'cred-1', friendlyName: 'Phone', createdAt: 1, authenticatorAttachment: 'platform' },
  ]);
  mockRevokePasskey.mockResolvedValue(undefined);
  await expect(auth().listPasskeys()).resolves.toEqual([
    { credentialId: 'cred-1', friendlyName: 'Phone', createdAt: 1, authenticatorAttachment: 'platform' },
  ]);
  expect(mockListPasskeys).toHaveBeenCalledWith('a');
  await auth().revokePasskey('cred-1');
  expect(mockRevokePasskey).toHaveBeenCalledWith('a', 'cred-1');
  expect(auth().status).toBe('Passkey removed. You can still sign in with email.');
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

  test('finishes loading when the session check fails', async () => {
    const [local, session] = [fakeStorage(), fakeStorage()];
    use(local, session);
    mockFetchMe.mockRejectedValue(new Error('Cognito is not configured.'));

    useAuthStore.setState({ sessionUser: null, tokens: null, tokensLoaded: false, hydrated: false });
    await auth().hydrate();
    expect(auth().tokensLoaded).toBe(true);
    expect(auth().sessionUser).toBeNull();
    expect(auth().hydrated).toBe(true);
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

  test('registers a passkey with the browser session instead of a bearer token', async () => {
    const [local, session] = [fakeStorage(), fakeStorage()];
    use(local, session);
    useAuthStore.setState({
      sessionUser: { userId: 'ann', email: 'a@b.c' },
      tokens: null,
    });
    mockStartPasskeyRegistration.mockResolvedValue({ challenge: 'web' });
    mockCreatePasskey.mockResolvedValue({ id: 'cred' });
    mockCompletePasskeyRegistration.mockResolvedValue(undefined);

    await auth().registerPasskey();
    expect(mockStartPasskeyRegistration).toHaveBeenCalledWith(undefined);
    expect(mockCompletePasskeyRegistration).toHaveBeenCalledWith(undefined, { id: 'cred' });
    expect(auth().error).toBeNull();
    expect(auth().status).toBe('Passkey added. You can use it the next time you sign in.');
  });

  test('lists and revokes passkeys with the browser session instead of a bearer token', async () => {
    const [local, session] = [fakeStorage(), fakeStorage()];
    use(local, session);
    useAuthStore.setState({
      sessionUser: { userId: 'ann', email: 'a@b.c' },
      tokens: null,
    });
    mockListPasskeys.mockResolvedValue([]);
    mockRevokePasskey.mockResolvedValue(undefined);

    await expect(auth().listPasskeys()).resolves.toEqual([]);
    expect(mockListPasskeys).toHaveBeenCalledWith(undefined);
    await auth().revokePasskey('cred-1');
    expect(mockRevokePasskey).toHaveBeenCalledWith(undefined, 'cred-1');
  });

  test('shows an error when a signed-out browser tries to add a passkey', async () => {
    const [local, session] = [fakeStorage(), fakeStorage()];
    use(local, session);
    useAuthStore.setState({ sessionUser: null, tokens: null });
    await expect(auth().registerPasskey()).rejects.toThrow('Sign in before adding a passkey');
    expect(auth().error).toBe('Sign in before adding a passkey');
    expect(mockStartPasskeyRegistration).not.toHaveBeenCalled();
  });
});