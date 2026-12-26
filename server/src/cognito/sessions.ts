import { randomBytes } from 'crypto';
import type { AuthTokens } from './idp';

const TTL_MS = 5 * 60 * 1000;

interface SessionEntry {
  tokens: AuthTokens;
  expiresAt: number;
}

const sessions = new Map<string, SessionEntry>();

function prune() {
  const now = Date.now();
  for (const [id, entry] of sessions) {
    if (entry.expiresAt <= now) sessions.delete(id);
  }
}

export function createAuthSession(tokens: AuthTokens): string {
  prune();
  const sid = randomBytes(24).toString('hex');
  sessions.set(sid, { tokens, expiresAt: Date.now() + TTL_MS });
  return sid;
}

export function takeAuthSession(sid: string): AuthTokens | null {
  prune();
  const entry = sessions.get(sid);
  if (!entry) return null;
  sessions.delete(sid);
  if (entry.expiresAt <= Date.now()) return null;
  return entry.tokens;
}
