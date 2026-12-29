import {
  beginStravaOAuthState,
  MISSING_SESSION_ID,
  readStravaCallback,
  STRAVA_STATE_MISMATCH,
} from '@/src/strava/callback';

describe('Strava OAuth callback query', () => {
  test('reports a missing session id when the server sent neither sid nor connected', () => {
    expect(readStravaCallback({})).toEqual({
      kind: 'missing-session',
      message: MISSING_SESSION_ID,
    });
    expect(readStravaCallback({ state: 'abc' })).toEqual({
      kind: 'missing-session',
      message: MISSING_SESSION_ID,
    });
  });

  test('treats connected=1 as a finished account connection', () => {
    expect(readStravaCallback({ connected: '1' })).toEqual({ kind: 'server-connected' });
  });

  test('rejects a sid when this app did not start the Strava sign-in', () => {
    expect(readStravaCallback({ sid: 'handoff', state: 's1' })).toEqual({
      kind: 'error',
      message: STRAVA_STATE_MISMATCH,
    });
  });

  test('rejects a sid whose state does not match the one this app started', () => {
    beginStravaOAuthState();
    expect(readStravaCallback({ sid: 'handoff', state: 'other' })).toEqual({
      kind: 'error',
      message: STRAVA_STATE_MISMATCH,
    });
  });

  test('accepts a sid when the returned state matches', () => {
    const state = beginStravaOAuthState();
    expect(readStravaCallback({ sid: 'handoff', state })).toEqual({
      kind: 'session',
      sid: 'handoff',
    });
  });

  test('surfaces a Strava error before looking for a session id', () => {
    expect(readStravaCallback({ error: 'access_denied' })).toEqual({
      kind: 'error',
      message: 'Strava error: access_denied',
    });
  });
});
