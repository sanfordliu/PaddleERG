import { createHash, randomBytes } from 'crypto';
import { cognitoHostedBase, getCognitoConfig } from './config';
import { claimsFromIdToken } from './jwt';
import type { AuthTokens } from './idp';

const STATE_TTL_MS = 10 * 60 * 1000;

interface PendingOAuth {
  verifier: string;
  provider: string;
  native: boolean;
  expiresAt: number;
}

const pending = new Map<string, PendingOAuth>();

function prune() {
  const now = Date.now();
  for (const [id, entry] of pending) {
    if (entry.expiresAt <= now) pending.delete(id);
  }
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(32));
  const challenge = base64Url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export type SocialProvider = 'Google' | 'SignInWithApple';

export function isSocialProvider(value: string): value is SocialProvider {
  return value === 'Google' || value === 'SignInWithApple';
}

export function beginSocialAuthorize(provider: SocialProvider, native = false): string {
  prune();
  const config = getCognitoConfig();
  if (provider === 'Google' && !config.googleEnabled) {
    throw new Error('Google sign-in is not configured on this server');
  }
  if (provider === 'SignInWithApple' && !config.appleEnabled) {
    throw new Error('Apple sign-in is not configured on this server');
  }
  const { verifier, challenge } = createPkcePair();
  const state = randomBytes(16).toString('hex');
  pending.set(state, { verifier, provider, native, expiresAt: Date.now() + STATE_TTL_MS });

  const params = new URLSearchParams({
    client_id: config.clientId,
    response_type: 'code',
    scope: 'openid email profile aws.cognito.signin.user.admin',
    redirect_uri: config.redirectUri,
    identity_provider: provider,
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
  return `${cognitoHostedBase(config)}/oauth2/authorize?${params.toString()}`;
}

export function peekPkceNative(state: string): boolean {
  prune();
  const entry = pending.get(state);
  return Boolean(entry && entry.expiresAt > Date.now() && entry.native);
}

export function takePkceSession(state: string): { verifier: string; native: boolean } | null {
  prune();
  const entry = pending.get(state);
  if (!entry) return null;
  pending.delete(state);
  if (entry.expiresAt <= Date.now()) return null;
  return { verifier: entry.verifier, native: entry.native };
}

export function takePkceVerifier(state: string): string | null {
  return takePkceSession(state)?.verifier ?? null;
}

export async function exchangeAuthorizationCode(
  code: string,
  verifier: string
): Promise<AuthTokens> {
  const config = getCognitoConfig();
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: config.clientId,
    code,
    redirect_uri: config.redirectUri,
    code_verifier: verifier,
  });
  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');
  const response = await fetch(`${cognitoHostedBase(config)}/oauth2/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${basic}`,
    },
    body,
  });
  const data = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    id_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!response.ok) {
    throw new Error(data.error_description || data.error || `Token exchange failed (${response.status})`);
  }
  if (!data.access_token || !data.id_token) {
    throw new Error('Cognito token response missing fields');
  }
  const claims = claimsFromIdToken(data.id_token);
  return {
    accessToken: data.access_token,
    idToken: data.id_token,
    refreshToken: data.refresh_token ?? '',
    expiresAt: Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600),
    email: claims.email,
    username: claims.username ?? claims.sub,
    sub: claims.sub,
  };
}
