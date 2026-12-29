import type { StravaTokens } from './oauth';
import { createOneTimeSessions } from '../http/oneTimeSessions';

const TTL_MS = 5 * 60 * 1000;
const sessions = createOneTimeSessions<StravaTokens>(TTL_MS);

/** Store tokens under a one-time sid for client handoff. */
export function createSession(tokens: StravaTokens): string {
  return sessions.create(tokens);
}

/** Consume a session once; returns null if missing/expired. */
export function takeSession(sid: string): StravaTokens | null {
  return sessions.take(sid);
}
