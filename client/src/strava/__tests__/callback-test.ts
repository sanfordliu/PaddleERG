import { MISSING_SESSION_ID, readStravaCallback } from '@/src/strava/callback';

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

  test('keeps the one-time sid handoff for clients that redeem tokens locally', () => {
    expect(readStravaCallback({ sid: 'handoff', state: 's1' })).toEqual({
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
