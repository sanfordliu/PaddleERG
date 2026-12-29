import { Platform } from 'react-native';
import {
  claimAuthSession,
  completePasskeyRegistration,
  completePasskeySignIn,
  listPasskeys,
  revokePasskey,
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
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({ username: 'a@b.c' });
    await completePasskeySignIn('54a844a8-40b1-70c7-ead4-618fd22124c2', 's', { id: 'c' });
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({
      username: '54a844a8-40b1-70c7-ead4-618fd22124c2',
      session: 's',
      credential: { id: 'c' },
    });
    await forgotPassword('a@b.c');
    await confirmForgotPassword('a@b.c', '1', 'Abcdefg1');
    await completePasskeyRegistration('a', { id: 'c' });
    await signOutRemote('a');

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        credentials: [
          {
            credentialId: 'cred-1',
            friendlyName: 'Phone',
            createdAt: 1,
            authenticatorAttachment: 'platform',
          },
        ],
      })
    );
    await expect(listPasskeys('a')).resolves.toEqual([
      {
        credentialId: 'cred-1',
        friendlyName: 'Phone',
        createdAt: 1,
        authenticatorAttachment: 'platform',
      },
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({ accessToken: 'a' });

    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'revoked' }));
    await revokePasskey('a', 'cred-1');
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({
      accessToken: 'a',
      credentialId: 'cred-1',
    });

    expect(fetchMock.mock.calls[0]?.[1]?.headers?.['x-paddleerg-native']).toBe('1');

    fetchMock.mockResolvedValueOnce(jsonResponse({ tokens: { accessToken: 'a2' } }));
    await expect(refreshAuthTokens('r', 'a@b.c')).resolves.toEqual({ accessToken: 'a2' });

    fetchMock.mockResolvedValueOnce(jsonResponse({ credentialCreationOptions: { challenge: 'x' } }));
    await expect(startPasskeyRegistration('a')).resolves.toEqual({ challenge: 'x' });
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({ accessToken: 'a' });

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

    fetchMock.mockResolvedValueOnce(jsonResponse({ credentialCreationOptions: { challenge: 'web' } }));
    await expect(startPasskeyRegistration()).resolves.toEqual({ challenge: 'web' });
    const startInit = fetchMock.mock.calls[2]?.[1] as RequestInit;
    expect(startInit.credentials).toBe('include');
    expect(JSON.parse(String(startInit.body))).toEqual({});
    expect((startInit.headers as Record<string, string>)['x-paddleerg-native']).toBeUndefined();

    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'registered' }));
    await completePasskeyRegistration(undefined, { id: 'c' });
    expect(JSON.parse(String((fetchMock.mock.calls[3]?.[1] as RequestInit).body))).toEqual({
      credential: { id: 'c' },
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({ credentials: [] }));
    await expect(listPasskeys()).resolves.toEqual([]);
    expect(JSON.parse(String((fetchMock.mock.calls[4]?.[1] as RequestInit).body))).toEqual({});

    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'revoked' }));
    await revokePasskey(undefined, 'cred-1');
    expect(JSON.parse(String((fetchMock.mock.calls[5]?.[1] as RequestInit).body))).toEqual({
      credentialId: 'cred-1',
    });
  });
});