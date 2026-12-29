import { Platform } from 'react-native';
import { apiUrl } from '@/src/strava/config';

export interface AuthTokens {
  accessToken: string;
  idToken: string;
  refreshToken: string;
  expiresAt: number;
  email?: string;
  username?: string;
  sub?: string;
}

export interface SessionUser {
  userId: string;
  email?: string | null;
  accessTokenExpiresAt?: number | null;
}

export interface AuthConfig {
  configured: boolean;
  methods: {
    email: boolean;
    google: boolean;
    apple: boolean;
    passkey: boolean;
  };
}

export interface SignedInResult {
  status: 'signed_in';
  tokens?: AuthTokens;
  user?: SessionUser;
}

export interface ChallengeResult {
  status: 'challenge';
  challengeName: string;
  session: string;
  challengeParameters: Record<string, string>;
  availableChallenges?: string[];
}

export type AuthApiResult = SignedInResult | ChallengeResult | { status: string; email?: string };

const isNativeClient = () => Platform.OS !== 'web';

export function isSignedInResult(result: AuthApiResult): result is SignedInResult {
  return result.status === 'signed_in';
}

export function isChallengeResult(result: AuthApiResult): result is ChallengeResult {
  return result.status === 'challenge' && 'session' in result;
}

export function tokensFromSignIn(result: SignedInResult): AuthTokens | null {
  return result.tokens ?? null;
}

export function userFromSignIn(result: SignedInResult): SessionUser | null {
  if (result.user) return result.user;
  const sub = result.tokens?.sub;
  if (!sub) return null;
  return {
    userId: sub,
    email: result.tokens?.email ?? null,
    accessTokenExpiresAt: result.tokens?.expiresAt ? result.tokens.expiresAt * 1000 : null,
  };
}

export class AuthApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null
  ) {
    super(message);
    this.name = 'AuthApiError';
  }

  /** The saved sign-in was refused, so only signing in again can help. */
  get signInEnded(): boolean {
    return this.code === 'NotAuthorizedException' || this.code === 'UserNotFoundException';
  }
}

function nativeHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return isNativeClient() ? { 'x-paddleerg-native': '1', ...extra } : extra;
}

type FetchInit = RequestInit & { auth?: boolean };

async function authFetch(path: string, init: FetchInit = {}): Promise<Response> {
  const { auth = false, headers, ...rest } = init;
  return fetch(apiUrl(path), {
    ...rest,
    credentials: isNativeClient() ? rest.credentials : 'include',
    headers: {
      ...nativeHeaders(),
      ...(headers as Record<string, string> | undefined),
    },
  });
}

async function parseJson(res: Response): Promise<Record<string, unknown>> {
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const message = typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new AuthApiError(message, res.status, typeof data.code === 'string' ? data.code : null);
  }
  return data;
}

async function post(path: string, body: unknown, extraHeaders?: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await authFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
  });
  return parseJson(res);
}

export async function fetchAuthConfig(): Promise<AuthConfig> {
  const res = await authFetch('/auth/config');
  const data = await parseJson(res);
  return data as unknown as AuthConfig;
}

export async function signUp(email: string, password: string): Promise<AuthApiResult> {
  return (await post('/auth/signup', { email, password })) as unknown as AuthApiResult;
}

export async function confirmSignUp(email: string, code: string): Promise<void> {
  await post('/auth/confirm', { email, code });
}

export async function resendConfirmation(email: string): Promise<void> {
  await post('/auth/resend', { email });
}

export async function signInWithPassword(email: string, password: string): Promise<AuthApiResult> {
  return (await post('/auth/signin/password', { email, password })) as unknown as AuthApiResult;
}

export async function startEmailOtp(email: string): Promise<AuthApiResult> {
  return (await post('/auth/signin/email-otp', { email })) as unknown as AuthApiResult;
}

export async function confirmEmailOtp(
  email: string,
  session: string,
  code: string
): Promise<AuthApiResult> {
  return (await post('/auth/signin/email-otp/confirm', { email, session, code })) as unknown as AuthApiResult;
}

export async function startPasskeySignIn(username: string): Promise<AuthApiResult> {
  return (await post('/auth/signin/passkey', { username })) as unknown as AuthApiResult;
}

export async function completePasskeySignIn(
  username: string,
  session: string,
  credential: unknown
): Promise<AuthApiResult> {
  return (await post('/auth/signin/passkey/complete', {
    username,
    session,
    credential,
  })) as unknown as AuthApiResult;
}

export async function refreshAuthTokens(
  refreshToken: string,
  username: string
): Promise<AuthTokens> {
  const data = await post('/auth/refresh', { refreshToken, username });
  return data.tokens as AuthTokens;
}

/** Browser cookie session: extends the httpOnly session when needed. */
export async function refreshSession(): Promise<SessionUser> {
  const data = await post('/auth/refresh', {});
  const user = data.user as SessionUser | undefined;
  if (!user?.userId) throw new AuthApiError('Sign-in did not refresh', 502, null);
  return user;
}

export async function fetchAuthMe(): Promise<SessionUser | null> {
  const res = await authFetch('/auth/me');
  if (res.status === 401) return null;
  const data = await parseJson(res);
  const user = data.user as SessionUser | undefined;
  return user?.userId ? user : null;
}

/** Moves bearer tokens from local storage into an httpOnly session cookie (web only). */
export async function importAuthSession(tokens: AuthTokens): Promise<SessionUser> {
  const data = await post(
    '/auth/import',
    {
      tokens: {
        accessToken: tokens.accessToken,
        idToken: tokens.idToken,
        refreshToken: tokens.refreshToken,
      },
    },
    { Authorization: `Bearer ${tokens.accessToken}` }
  );
  const user = data.user as SessionUser | undefined;
  if (!user?.userId) throw new AuthApiError('Import did not complete', 502, null);
  return user;
}

export async function forgotPassword(email: string): Promise<void> {
  await post('/auth/forgot', { email });
}

export async function confirmForgotPassword(
  email: string,
  code: string,
  password: string
): Promise<void> {
  await post('/auth/forgot/confirm', { email, code, password });
}

export async function startPasskeyRegistration(accessToken?: string): Promise<unknown> {
  const data = await post('/auth/passkey/register/start', accessToken ? { accessToken } : {});
  return data.credentialCreationOptions;
}

export async function completePasskeyRegistration(
  accessToken: string | undefined,
  credential: unknown
): Promise<void> {
  await post(
    '/auth/passkey/register/complete',
    accessToken ? { accessToken, credential } : { credential }
  );
}

export interface PasskeyCredential {
  credentialId: string;
  friendlyName: string | null;
  createdAt: number | null;
  authenticatorAttachment: string | null;
}

export async function listPasskeys(accessToken?: string): Promise<PasskeyCredential[]> {
  const data = await post('/auth/passkey/list', accessToken ? { accessToken } : {});
  return Array.isArray(data.credentials) ? (data.credentials as PasskeyCredential[]) : [];
}

export async function revokePasskey(accessToken: string | undefined, credentialId: string): Promise<void> {
  await post(
    '/auth/passkey/revoke',
    accessToken ? { accessToken, credentialId } : { credentialId }
  );
}

export async function signOutRemote(accessToken?: string): Promise<void> {
  await post('/auth/signout', accessToken ? { accessToken } : {});
}

export async function redeemAuthSession(sid: string): Promise<AuthTokens> {
  const res = await authFetch(`/auth/session/${encodeURIComponent(sid)}`);
  const data = await parseJson(res);
  return data.tokens as AuthTokens;
}

export async function claimAuthSession(sid: string): Promise<SessionUser> {
  const data = await post(`/auth/session/${encodeURIComponent(sid)}/claim`, {});
  const user = userFromSignIn(data as unknown as SignedInResult);
  if (!user) throw new AuthApiError('Session claim did not complete', 502, null);
  return user;
}