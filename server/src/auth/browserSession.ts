import crypto from 'crypto';
import type { Request, Response } from 'express';
import type { AuthTokens } from '../cognito/idp';
import { refreshTokens } from '../cognito/idp';
import { decodeJwtPayload, refreshUsernameFromTokens } from '../cognito/jwt';
import { verifyAccessToken } from '../account/auth';
import { isStorageConfigured } from '../account/config';
import { isTokenEncryptionConfigured } from '../account/crypto';
import { getAccountStore } from '../account/store';
import { clearSessionCookie, readSessionId, setSessionCookie } from './cookies';

const TTL_MS = 30 * 86_400_000;

type MemoryEntry = { tokens: AuthTokens; expiresAt: number; userId: string; email: string | null };
const memory = new Map<string, MemoryEntry>();

function useTableSessions(): boolean {
  return isStorageConfigured() && isTokenEncryptionConfigured();
}

function sweepMemory(): void {
  const now = Date.now();
  for (const [id, entry] of memory) {
    if (entry.expiresAt <= now) memory.delete(id);
  }
}

function payloadFromToken(token: string): Record<string, unknown> | null {
  try {
    return decodeJwtPayload(token);
  } catch {
    return null;
  }
}

function emailFromTokens(tokens: AuthTokens, userId: string): string | null {
  const payload = payloadFromToken(tokens.idToken);
  if (!payload) return null;
  if (typeof payload.sub === 'string' && payload.sub && payload.sub !== userId) return null;
  const email = payload.email;
  return typeof email === 'string' && email ? email : null;
}

export type SessionUser = {
  userId: string;
  email: string | null;
  accessTokenExpiresAt: number | null;
};

function sessionUserFromTokens(tokens: AuthTokens, userId: string, email: string | null): SessionUser {
  const payload = payloadFromToken(tokens.accessToken);
  const exp = typeof payload?.exp === 'number' ? payload.exp * 1000 : Date.now() + 3_600_000;
  return { userId, email, accessTokenExpiresAt: exp };
}

export async function createBrowserSession(
  req: Request,
  res: Response,
  tokens: AuthTokens,
): Promise<SessionUser> {
  const userId = await verifyAccessToken(tokens.accessToken);
  const sid = crypto.randomBytes(24).toString('base64url');
  const email = emailFromTokens(tokens, userId);
  const expiresAt = Date.now() + TTL_MS;
  if (useTableSessions()) {
    await getAccountStore().saveBrowserSession(sid, userId, email, tokens, expiresAt);
  } else {
    sweepMemory();
    memory.set(sid, { tokens, expiresAt, userId, email });
  }
  setSessionCookie(req, res, sid);
  return sessionUserFromTokens(tokens, userId, email);
}

export async function destroyBrowserSession(req: Request, res: Response): Promise<void> {
  const sid = readSessionId(req);
  if (sid) {
    if (useTableSessions()) await getAccountStore().removeBrowserSession(sid);
    else memory.delete(sid);
  }
  clearSessionCookie(req, res);
}

async function refreshIfNeeded(tokens: AuthTokens, email: string | null, userId: string): Promise<{
  access: string;
  tokens: AuthTokens;
  userId: string;
  email: string | null;
}> {
  try {
    await verifyAccessToken(tokens.accessToken);
    return { access: tokens.accessToken, tokens, userId, email };
  } catch {
    const username = refreshUsernameFromTokens(tokens, userId);
    if (!username) throw new Error('missing_cognito_username');
    const next = await refreshTokens(tokens.refreshToken, username);
    const nextUser = await verifyAccessToken(next.accessToken);
    const nextEmail = emailFromTokens(next, nextUser) ?? email;
    return { access: next.accessToken, tokens: next, userId: nextUser, email: nextEmail };
  }
}

async function entryFromSid(sid: string): Promise<MemoryEntry | null> {
  if (useTableSessions()) {
    const row = await getAccountStore().loadBrowserSession(sid);
    if (!row) return null;
    return {
      tokens: row.tokens as AuthTokens,
      expiresAt: row.expiresAt,
      userId: row.userId,
      email: row.email,
    };
  }
  sweepMemory();
  const entry = memory.get(sid);
  if (!entry || entry.expiresAt <= Date.now()) {
    memory.delete(sid);
    return null;
  }
  return entry;
}

async function persistRefresh(sid: string, entry: MemoryEntry, next: {
  tokens: AuthTokens;
  userId: string;
  email: string | null;
}): Promise<void> {
  if (next.tokens === entry.tokens) return;
  if (useTableSessions()) {
    await getAccountStore().saveBrowserSession(
      sid,
      next.userId,
      next.email,
      next.tokens,
      entry.expiresAt,
    );
  } else {
    memory.set(sid, { ...entry, tokens: next.tokens, userId: next.userId, email: next.email });
  }
}

async function sessionFromRequest(req: Request): Promise<{
  sid: string;
  entry: MemoryEntry;
  next: Awaited<ReturnType<typeof refreshIfNeeded>>;
} | null> {
  const sid = readSessionId(req);
  if (!sid) return null;
  const entry = await entryFromSid(sid);
  if (!entry) return null;
  const next = await refreshIfNeeded(entry.tokens, entry.email, entry.userId);
  await persistRefresh(sid, entry, next);
  return { sid, entry, next };
}

/** Returns a valid access token for the session cookie, refreshing Cognito tokens when needed. */
export async function accessTokenFromRequest(req: Request): Promise<string | null> {
  const session = await sessionFromRequest(req);
  return session?.next.access ?? null;
}

export async function sessionUserFromRequest(req: Request): Promise<SessionUser | null> {
  const session = await sessionFromRequest(req);
  if (!session) return null;
  return sessionUserFromTokens(session.next.tokens, session.next.userId, session.next.email);
}

export async function bindSessionUser(tokens: AuthTokens): Promise<string> {
  return verifyAccessToken(tokens.accessToken);
}

/** Test helper */
export function _clearAllBrowserSessions(): void {
  memory.clear();
}

/** Test helper: store a session that may already have an expired access token. */
export function _storeBrowserSessionForTest(
  sid: string,
  tokens: AuthTokens,
  userId: string,
  email: string | null,
  expiresAt = Date.now() + TTL_MS,
): void {
  memory.set(sid, { tokens, expiresAt, userId, email });
}
