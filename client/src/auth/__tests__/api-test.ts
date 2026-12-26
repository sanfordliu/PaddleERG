import { Platform } from 'react-native';
import {
  claimAuthSession,
  completePasskeyRegistration,
  completePasskeySignIn,
  confirmEmailOtp,
  confirmForgotPassword,
  confirmSignUp,
  fetchAuthConfig,
  fetchAuthMe,
  forgotPassword,
  redeemAuthSession,
  refreshAuthTokens,
  resendConfirmation,
  signInWithPassword,
  signOutRemote,
  signUp,
  startEmailOtp,
  startPasskeyRegistration,
  startPasskeySignIn,
} from '@/src/auth/api';

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('auth api', () => {
  const fetchMock = jest.fn();
  const { OS } = Platform;

  beforeEach(() => {
    Platform.OS = 'ios';
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    Platform.OS = OS;
    fetchMock.mockReset();
  });

  test('reads config and maps errors', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ configured: false, methods: { email: false, google: false, apple: false, passkey: false } })
    );
    await expect(fetchAuthConfig()).resolves.toMatchObject({ configured: false });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'nope' }, 503));
    await expect(fetchAuthConfig()).rejects.toThrow('nope');
  });

  test('posts email, passkey, and session calls with native header', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status: 'signed_in', tokens: { accessToken: 'a' } }));
    await signUp('a@b.c', 'Abcdefg1');
    await confirmSignUp('a@b.c', '1');
    await resendConfirmation('a@b.c');
    await signInWithPassword('a@b.c', 'Abcdefg1');
    await startEmailOtp('a@b.c');
    await confirmEmailOtp('a@b.c', 's', '1');
    await startPasskeySignIn('a@b.c');
    await completePasskeySignIn('a@b.c', 's', { id: 'c' });
    await forgotPassword('a@b.c');
    await confirmForgotPassword('a@b.c', '1', 'Abcdefg1');
    await completePasskeyRegistration('a', { id: 'c' });
    await signOutRemote('a');

    expect(fetchMock.mock.calls[0]?.[1]?.headers?.['x-paddleerg-native']).toBe('1');

    fetchMock.mockResolvedValueOnce(jsonResponse({ tokens: { accessToken: 'a2' } }));
    await expect(refreshAuthTokens('r', 'a@b.c')).resolves.toEqual({ accessToken: 'a2' });

    fetchMock.mockResolvedValueOnce(jsonResponse({ credentialCreationOptions: { challenge: 'x' } }));
    await expect(startPasskeyRegistration('a')).resolves.toEqual({ challenge: 'x' });

    fetchMock.mockResolvedValueOnce(jsonResponse({ tokens: { accessToken: 'sid' } }));
    await expect(redeemAuthSession('abc')).resolves.toEqual({ accessToken: 'sid' });
  });

  test('web claim and me use credentials without native header', async () => {
    Platform.OS = 'web';
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ user: { userId: 'u1', email: 'a@b.c', accessTokenExpiresAt: 1 } })
    );
    await expect(fetchAuthMe()).resolves.toMatchObject({ userId: 'u1' });
    const meInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(meInit.credentials).toBe('include');
    expect((meInit.headers as Record<string, string>)['x-paddleerg-native']).toBeUndefined();

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ status: 'signed_in', user: { userId: 'u1', email: 'a@b.c' } })
    );
    await expect(claimAuthSession('sid-1')).resolves.toMatchObject({ userId: 'u1' });
    expect((fetchMock.mock.calls[1]?.[1] as RequestInit).credentials).toBe('include');
  });
});