export const MISSING_SESSION_ID = 'No session id received from server.';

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

/** Interpret the query string the server sends to `/strava-callback`. */
export function readStravaCallback(params: StravaCallbackParams): StravaCallbackResult {
  const error = firstParam(params.error);
  if (error) {
    return { kind: 'error', message: `Strava error: ${error}` };
  }
  // Signed-in web OAuth saves tokens on the account and returns here without a sid.
  if (firstParam(params.connected) === '1') {
    return { kind: 'server-connected' };
  }
  const sid = firstParam(params.sid);
  if (!sid) {
    return { kind: 'missing-session', message: MISSING_SESSION_ID };
  }
  return { kind: 'session', sid };
}
