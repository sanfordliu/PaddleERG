import { randomBytes } from 'crypto';

const TTL_MS = 10 * 60_000;
const states = new Map<string, { userId: string; native: boolean; expiresAt: number }>();
const nativeStates = new Map<string, number>();

function sweep(): void {
  const now = Date.now();
  for (const [id, entry] of states) {
    if (entry.expiresAt <= now) states.delete(id);
  }
  for (const [id, expiresAt] of nativeStates) {
    if (expiresAt <= now) nativeStates.delete(id);
  }
}

export function rememberNativeStravaState(state: string): void {
  sweep();
  nativeStates.set(state, Date.now() + TTL_MS);
}

export function isNativeStravaState(state: string): boolean {
  sweep();
  const expiresAt = nativeStates.get(state);
  return expiresAt != null && expiresAt > Date.now();
}

export function takeNativeStravaState(state: string): boolean {
  const native = isNativeStravaState(state);
  nativeStates.delete(state);
  return native;
}

export function beginStravaOAuth(userId: string, native = false): string {
  sweep();
  const state = randomBytes(16).toString('hex');
  states.set(state, { userId, native, expiresAt: Date.now() + TTL_MS });
  if (native) nativeStates.set(state, Date.now() + TTL_MS);
  return state;
}

export function takeStravaOAuthUser(state: string): string | null {
  sweep();
  const entry = states.get(state);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  states.delete(state);
  return entry.userId;
}