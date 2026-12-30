import request from 'supertest';
import { configureCognito, token, trustTestKeys } from '../../account/__tests__/fixtures';
import { createApp } from '../../app';
import * as oauth from '../../cognito/oauth';
import * as stravaOauth from '../../strava/oauth';
import { nativeClientReturnUrl, wantsNativeClientReturn } from '../nativeReturn';

describe('native OAuth return', () => {
  const prev = { ...process.env };

  beforeEach(() => {
    process.env.STRAVA_CLIENT_ID = 'cid';
    process.env.STRAVA_CLIENT_SECRET = 'csecret';
    process.env.STRAVA_REDIRECT_URI = 'http://api.test/strava/callback';
    process.env.CLIENT_RETURN_URL = 'http://app.test';
    process.env.CORS_ORIGINS = 'http://app.test';
    delete process.env.DATA_TABLE_NAME;
  });

  afterEach(() => {
    process.env = { ...prev };
    jest.restoreAllMocks();
  });

  test('builds paddleerg callback URLs and leaves web returns alone', () => {
    expect(nativeClientReturnUrl('auth-callback', new URLSearchParams({ sid: 'abc' }))).toBe(
      'paddleerg://auth-callback?sid=abc'
    );
    expect(wantsNativeClientReturn({ query: { client: 'native' } } as never)).toBe(true);
    expect(wantsNativeClientReturn({ query: {} } as never)).toBe(false);
  });

  test('native Cognito callback returns to the app scheme', async () => {
    configureCognito();
    process.env.COGNITO_GOOGLE_ENABLED = 'true';
    const start = await request(createApp()).get('/auth/authorize?provider=Google&client=native');
    expect(start.status).toBe(302);
    const state = new URL(start.headers.location).searchParams.get('state');
    jest.spyOn(oauth, 'exchangeAuthorizationCode').mockResolvedValue({
      accessToken: 'a',
      idToken: 'i',
      refreshToken: 'r',
      expiresAt: 1,
      sub: 'u1',
    });
    const cb = await request(createApp()).get(`/auth/callback?code=xyz&state=${state}`);
    expect(cb.status).toBe(302);
    expect(cb.headers.location).toMatch(/^paddleerg:\/\/auth-callback\?sid=/);
  });

  test('web Cognito callback still returns to the web client', async () => {
    configureCognito();
    jest.spyOn(oauth, 'takePkceSession').mockReturnValue({ verifier: 'verifier', native: false });
    jest.spyOn(oauth, 'peekPkceNative').mockReturnValue(false);
    jest.spyOn(oauth, 'exchangeAuthorizationCode').mockResolvedValue({
      accessToken: 'a',
      idToken: 'i',
      refreshToken: 'r',
      expiresAt: 1,
      sub: 'u1',
    });
    const cb = await request(createApp()).get('/auth/callback?code=xyz&state=s1');
    expect(cb.headers.location).toMatch(/^http:\/\/app\.test\/auth-callback\?sid=/);
  });

  test('native Strava authorize and callback return to the app scheme', async () => {
    const start = await request(createApp()).get('/strava/authorize?state=native-state&client=native');
    expect(start.status).toBe(302);
    jest.spyOn(stravaOauth, 'exchangeAuthorizationCode').mockResolvedValue({
      access_token: 'a',
      refresh_token: 'r',
      expires_at: 1,
    });
    const cb = await request(createApp()).get('/strava/callback?code=xyz&state=native-state');
    expect(cb.headers.location).toMatch(/^paddleerg:\/\/strava-callback\?sid=.+&state=native-state$/);
  });

  test('native ticket lets a signed-in phone start Strava without a browser cookie', async () => {
    process.env.DATA_TABLE_NAME = 'unused';
    configureCognito();
    trustTestKeys();
    const ticketRes = await request(createApp())
      .post('/strava/native-ticket')
      .set('Authorization', `Bearer ${token('user-1')}`);
    expect(ticketRes.status).toBe(200);
    const start = await request(createApp()).get(
      `/strava/authorize?client=native&ticket=${ticketRes.body.ticket}`
    );
    expect(start.status).toBe(302);
  });
});
