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
  tokens: AuthTokens;
}

export interface ChallengeResult {
  status: 'challenge';
  challengeName: string;
  session: string;
  challengeParameters: Record<string, string>;
  availableChallenges?: string[];
}

export type AuthApiResult = SignedInResult | ChallengeResult | { status: string; email?: string };

export function isSignedInResult(result: AuthApiResult): result is SignedInResult {
  return result.status === 'signed_in' && 'tokens' in result;
}

export function isChallengeResult(result: AuthApiResult): result is ChallengeResult {
  return result.status === 'challenge' && 'session' in result;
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

async function parseJson(res: Response): Promise<Record<string, unknown>> {
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const message = typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new AuthApiError(message, res.status, typeof data.code === 'string' ? data.code : null);
  }
  return data;
}

async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parseJson(res);
}

export async function fetchAuthConfig(): Promise<AuthConfig> {
  const res = await fetch(apiUrl('/auth/config'));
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

export async function startPasskeySignIn(email: string): Promise<AuthApiResult> {
  return (await post('/auth/signin/passkey', { email })) as unknown as AuthApiResult;
}

export async function completePasskeySignIn(
  email: string,
  session: string,
  credential: unknown
): Promise<AuthApiResult> {
  return (await post('/auth/signin/passkey/complete', {
    email,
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

export async function startPasskeyRegistration(accessToken: string): Promise<unknown> {
  const data = await post('/auth/passkey/register/start', { accessToken });
  return data.credentialCreationOptions;
}

export async function completePasskeyRegistration(
  accessToken: string,
  credential: unknown
): Promise<void> {
  await post('/auth/passkey/register/complete', { accessToken, credential });
}

export async function signOutRemote(accessToken: string): Promise<void> {
  await post('/auth/signout', { accessToken });
}

export async function redeemAuthSession(sid: string): Promise<AuthTokens> {
  const res = await fetch(apiUrl(`/auth/session/${encodeURIComponent(sid)}`));
  const data = await parseJson(res);
  return data.tokens as AuthTokens;
}
