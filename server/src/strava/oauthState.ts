import { randomBytes } from 'crypto';

const TTL_MS = 10 * 60_000;
const states = new Map<string, { userId: string; expiresAt: number }>();

function sweep(): void {
  const now = Date.now();
  for (const [id, entry] of states) {
    if (entry.expiresAt <= now) states.delete(id);
  }
}

export function beginStravaOAuth(userId: string): string {
  sweep();
  const state = randomBytes(16).toString('hex');
  states.set(state, { userId, expiresAt: Date.now() + TTL_MS });
  return state;
}

export function takeStravaOAuthUser(state: string): string | null {
  sweep();
  const entry = states.get(state);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  states.delete(state);
  return entry.userId;
}