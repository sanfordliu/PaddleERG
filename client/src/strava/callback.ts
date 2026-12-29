import { Platform } from 'react-native';

export const MISSING_SESSION_ID = 'No session id received from server.';
export const STRAVA_STATE_MISMATCH = 'Strava sign-in did not match this app. Try connecting again.';

const STATE_KEY = 'paddleerg-strava-state';
let nativeState: string | null = null;

export type StravaCallbackParams = {
  sid?: string | string[];
  error?: string | string[];
  connected?: string | string[];
  state?: string | string[];
};

export type StravaCallbackResult =
  | { kind: 'error'; message: string }
  | { kind: 'server-connected' }
  | { kind: 'session'; sid: string }
  | { kind: 'missing-session'; message: string };

function firstParam(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function randomState(): string {
  const bytes = new Uint8Array(16);
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('Secure random values are not available');
  }
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function beginStravaOAuthState(): string {
  const state = randomState();
  if (Platform.OS === 'web' && typeof sessionStorage !== 'undefined') {
    sessionStorage.setItem(STATE_KEY, state);
  } else {
    nativeState = state;
  }
  return state;
}

function takeStoredState(): string | null {
  if (Platform.OS === 'web' && typeof sessionStorage !== 'undefined') {
    const stored = sessionStorage.getItem(STATE_KEY);
    sessionStorage.removeItem(STATE_KEY);
    return stored;
  }
  const stored = nativeState;
  nativeState = null;
  return stored;
}

/** Interpret the query string the server sends to `/strava-callback`. */
export function readStravaCallback(params: StravaCallbackParams): StravaCallbackResult {
  const error = firstParam(params.error);
  if (error) {
    return { kind: 'error', message: `Strava error: ${error}` };
  }
  // Signed-in web OAuth saves tokens on the account and returns here without a sid.
  if (firstParam(params.connected) === '1') {
    takeStoredState();
    return { kind: 'server-connected' };
  }
  const sid = firstParam(params.sid);
  if (!sid) {
    return { kind: 'missing-session', message: MISSING_SESSION_ID };
  }
  const expected = takeStoredState();
  const returned = firstParam(params.state);
  if (!expected || returned !== expected) {
    return { kind: 'error', message: STRAVA_STATE_MISMATCH };
  }
  return { kind: 'session', sid };
}
