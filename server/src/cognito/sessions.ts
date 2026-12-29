import type { AuthTokens } from './idp';
import { createOneTimeSessions } from '../http/oneTimeSessions';

const TTL_MS = 5 * 60 * 1000;
const sessions = createOneTimeSessions<AuthTokens>(TTL_MS);

export function createAuthSession(tokens: AuthTokens): string {
  return sessions.create(tokens);
}

export function takeAuthSession(sid: string): AuthTokens | null {
  return sessions.take(sid);
}
