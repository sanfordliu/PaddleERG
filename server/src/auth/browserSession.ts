import crypto from 'crypto';
import type { Request, Response } from 'express';
import type { AuthTokens } from '../cognito/idp';
import { refreshTokens } from '../cognito/idp';
import { getAccessTokenVerifier } from '../account/auth';
import { clearSessionCookie, readSessionId, setSessionCookie } from './cookies';

const TTL_MS = 30 * 86_400_000;
const sessions = new Map<
  string,
  { tokens: AuthTokens; expiresAt: number; userId: string; email: string | null }
>();

function sweep(): void {
  const now = Date.now();
  for (const [id, entry] of sessions) {
    if (entry.expiresAt <= now) sessions.delete(id);
  }
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const payload = token.split('.')[1];
    if (!payload) return null;
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function emailFromTokens(tokens: AuthTokens): string | null {
  const payload = decodeJwtPayload(tokens.idToken);
  const email = payload?.email;
  return typeof email === 'string' && email ? email : null;
}

async function userIdFromAccess(accessToken: string): Promise<string> {
  const { sub } = await getAccessTokenVerifier().verify(accessToken);
  if (typeof sub !== 'string' || !sub) throw new Error('missing_sub');
  return sub;
}

export type SessionUser = {
  userId: string;
  email: string | null;
  accessTokenExpiresAt: number | null;
};

export function createBrowserSession(
  req: Request,
  res: Response,
  tokens: AuthTokens,
): SessionUser {
  sweep();
  const sid = crypto.randomBytes(24).toString('base64url');
  const payload = decodeJwtPayload(tokens.accessToken);
  const exp = typeof payload?.exp === 'number' ? payload.exp * 1000 : Date.now() + 3_600_000;
  const email = emailFromTokens(tokens);
  const sub = typeof payload?.sub === 'string' ? payload.sub : '';
  sessions.set(sid, {
    tokens,
    expiresAt: Date.now() + TTL_MS,
    userId: sub,
    email,
  });
  setSessionCookie(req, res, sid);
  return { userId: sub, email, accessTokenExpiresAt: exp };
}

export function destroyBrowserSession(req: Request, res: Response): void {
  const sid = readSessionId(req);
  if (sid) sessions.delete(sid);
  clearSessionCookie(req, res);
}

async function refreshIfNeeded(
  entry: { tokens: AuthTokens; userId: string; email: string | null },
): Promise<string> {
  const access = entry.tokens.accessToken;
  try {
    await getAccessTokenVerifier().verify(access);
    return access;
  } catch {
    const username = entry.email ?? entry.userId;
    const next = await refreshTokens(entry.tokens.refreshToken, username);
    entry.tokens = next;
    const payload = decodeJwtPayload(next.accessToken);
    entry.userId = typeof payload?.sub === 'string' ? payload.sub : entry.userId;
    entry.email = emailFromTokens(next) ?? entry.email;
    return next.accessToken;
  }
}

/** Returns a valid access token for the session cookie, refreshing Cognito tokens when needed. */
export async function accessTokenFromRequest(req: Request): Promise<string | null> {
  sweep();
  const sid = readSessionId(req);
  if (!sid) return null;
  const entry = sessions.get(sid);
  if (!entry || entry.expiresAt <= Date.now()) {
    if (sid) sessions.delete(sid);
    return null;
  }
  return refreshIfNeeded(entry);
}

export async function sessionUserFromRequest(req: Request): Promise<SessionUser | null> {
  sweep();
  const sid = readSessionId(req);
  if (!sid) return null;
  const entry = sessions.get(sid);
  if (!entry || entry.expiresAt <= Date.now()) {
    sessions.delete(sid);
    return null;
  }
  const access = await refreshIfNeeded(entry);
  const payload = decodeJwtPayload(access);
  const exp = typeof payload?.exp === 'number' ? payload.exp * 1000 : null;
  return { userId: entry.userId, email: entry.email, accessTokenExpiresAt: exp };
}

export async function bindSessionUser(tokens: AuthTokens): Promise<string> {
  return userIdFromAccess(tokens.accessToken);
}

/** Test helper */
export function _clearAllBrowserSessions(): void {
  sessions.clear();
}