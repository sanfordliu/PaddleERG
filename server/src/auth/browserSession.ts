import crypto from 'crypto';
import type { Request, Response } from 'express';
import type { AuthTokens } from '../cognito/idp';
import { refreshTokens } from '../cognito/idp';
import { refreshUsernameFromTokens } from '../cognito/jwt';
import { getAccessTokenVerifier } from '../account/auth';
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

function sessionUserFromTokens(tokens: AuthTokens, userId: string, email: string | null): SessionUser {
  const payload = decodeJwtPayload(tokens.accessToken);
  const exp = typeof payload?.exp === 'number' ? payload.exp * 1000 : Date.now() + 3_600_000;
  return { userId, email, accessTokenExpiresAt: exp };
}

export async function createBrowserSession(
  req: Request,
  res: Response,
  tokens: AuthTokens,
): Promise<SessionUser> {
  const sid = crypto.randomBytes(24).toString('base64url');
  const email = emailFromTokens(tokens);
  const payload = decodeJwtPayload(tokens.accessToken);
  const userId = typeof payload?.sub === 'string' ? payload.sub : '';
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
    await getAccessTokenVerifier().verify(tokens.accessToken);
    return { access: tokens.accessToken, tokens, userId, email };
  } catch {
    const username = refreshUsernameFromTokens(tokens, userId);
    if (!username) throw new Error('missing_cognito_username');
    const next = await refreshTokens(tokens.refreshToken, username);
    const payload = decodeJwtPayload(next.accessToken);
    const nextUser = typeof payload?.sub === 'string' ? payload.sub : userId;
    const nextEmail = emailFromTokens(next) ?? email;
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

/** Returns a valid access token for the session cookie, refreshing Cognito tokens when needed. */
export async function accessTokenFromRequest(req: Request): Promise<string | null> {
  const sid = readSessionId(req);
  if (!sid) return null;
  const entry = await entryFromSid(sid);
  if (!entry) return null;
  const next = await refreshIfNeeded(entry.tokens, entry.email, entry.userId);
  if (useTableSessions() && next.tokens !== entry.tokens) {
    await getAccountStore().saveBrowserSession(
      sid,
      next.userId,
      next.email,
      next.tokens,
      entry.expiresAt,
    );
  } else if (!useTableSessions()) {
    memory.set(sid, { ...entry, tokens: next.tokens, userId: next.userId, email: next.email });
  }
  return next.access;
}

export async function sessionUserFromRequest(req: Request): Promise<SessionUser | null> {
  const sid = readSessionId(req);
  if (!sid) return null;
  const entry = await entryFromSid(sid);
  if (!entry) return null;
  const next = await refreshIfNeeded(entry.tokens, entry.email, entry.userId);
  return sessionUserFromTokens(next.tokens, next.userId, next.email);
}

export async function bindSessionUser(tokens: AuthTokens): Promise<string> {
  return userIdFromAccess(tokens.accessToken);
}

/** Test helper */
export function _clearAllBrowserSessions(): void {
  memory.clear();
}