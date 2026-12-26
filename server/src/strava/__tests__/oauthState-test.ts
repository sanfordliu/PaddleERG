import { beginStravaOAuth, takeStravaOAuthUser } from '../oauthState';

describe('strava oauth state', () => {
  test('binds a user to state once', () => {
    const state = beginStravaOAuth('user-1');
    expect(takeStravaOAuthUser(state)).toBe('user-1');
    expect(takeStravaOAuthUser(state)).toBeNull();
    expect(takeStravaOAuthUser('missing')).toBeNull();
  });
});