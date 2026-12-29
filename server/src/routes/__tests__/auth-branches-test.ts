import request from 'supertest';
import {
  CLIENT,
  configureCognito as configureTestCognito,
  POOL,
  token,
  trustTestKeys,
} from '../../account/__tests__/fixtures';
import { _clearAllBrowserSessions } from '../../auth/browserSession';
import { createApp } from '../../app';
import { CognitoError } from '../../cognito/idp';
import * as idp from '../../cognito/idp';
import * as oauth from '../../cognito/oauth';

function signedTokens(sub = 'user-1') {
  return {
    accessToken: token(sub),
    idToken: token(sub, { email: 'a@b.c', token_use: 'id', aud: CLIENT }),
    refreshToken: 'r',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    email: 'a@b.c',
  };
}

function configureCognito() {
  configureTestCognito();
  process.env.COGNITO_USER_POOL_ID = POOL;
  process.env.COGNITO_CLIENT_ID = CLIENT;
  process.env.COGNITO_CLIENT_SECRET = 'secret';
  process.env.COGNITO_GOOGLE_ENABLED = 'true';
  process.env.CLIENT_RETURN_URL = 'http://app.test';
  trustTestKeys();
}

describe('auth route branches', () => {
  const prev = { ...process.env };

  beforeEach(() => {
    _clearAllBrowserSessions();
  });

  afterEach(() => {
    process.env = { ...prev };
    _clearAllBrowserSessions();
    jest.restoreAllMocks();
  });

  test('unconfigured and invalid input cover the remaining auth guards', async () => {
    delete process.env.COGNITO_CLIENT_ID;
    const app = createApp();
    for (const path of [
      '/auth/confirm',
      '/auth/resend',
      '/auth/signin/password',
      '/auth/signin/email-otp',
      '/auth/signin/email-otp/confirm',
      '/auth/signin/passkey',
      '/auth/signin/passkey/complete',
      '/auth/refresh',
      '/auth/forgot',
      '/auth/forgot/confirm',
      '/auth/passkey/register/start',
      '/auth/passkey/register/complete',
      '/auth/passkey/list',
      '/auth/passkey/revoke',
      '/auth/signout',
      '/auth/import',
    ]) {
      expect((await request(app).post(path).send({})).status).toBe(503);
    }
    expect((await request(app).get('/auth/me')).status).toBe(503);
    expect((await request(app).get('/auth/authorize?provider=Google')).status).toBe(503);

    configureCognito();
    const configured = createApp();
    for (const path of [
      '/auth/confirm',
      '/auth/resend',
      '/auth/signin/password',
      '/auth/signin/email-otp',
      '/auth/signin/email-otp/confirm',
      '/auth/forgot',
      '/auth/forgot/confirm',
    ]) {
      expect((await request(configured).post(path).send({ email: 'nope' })).status).toBe(400);
    }
    jest.spyOn(idp, 'startPasskeySignIn').mockResolvedValue({
      kind: 'challenge',
      challenge: {
        challengeName: 'WEB_AUTHN',
        session: 'sess',
        challengeParameters: { CREDENTIAL_REQUEST_OPTIONS: '{}' },
      },
    });
    expect((await request(configured).post('/auth/signin/passkey').send({ username: 'nope' })).status).toBe(
      200
    );
    expect(idp.startPasskeySignIn).toHaveBeenCalledWith('nope');
    expect(
      (await request(configured).post('/auth/signin/passkey').send({ username: 'bad user' })).status
    ).toBe(400);
    expect(
      (
        await request(configured)
          .post('/auth/signin/email-otp')
          .send({ email: '54a844a8-40b1-70c7-ead4-618fd22124c2' })
      ).status
    ).toBe(400);
    expect(
      (
        await request(configured)
          .post('/auth/forgot/confirm')
          .send({ email: 'a@b.c', code: '1', password: 'weak' })
      ).status
    ).toBe(400);
    expect((await request(configured).post('/auth/passkey/register/complete').send({})).status).toBe(400);
    expect((await request(configured).get('/auth/me')).status).toBe(401);
    expect(
      (await request(configured).get('/auth/me').set('x-paddleerg-native', '1')).status
    ).toBe(400);
  });

  test('native sign-in returns bearer tokens and sendError maps Cognito failures', async () => {
    configureCognito();
    jest.spyOn(idp, 'signInWithPassword').mockResolvedValue({
      kind: 'tokens',
      tokens: signedTokens(),
    });
    const native = await request(createApp())
      .post('/auth/signin/password')
      .set('x-paddleerg-native', '1')
      .send({ email: 'a@b.c', password: 'Abcdefg1' });
    expect(native.body.tokens.accessToken).toBeTruthy();

    jest.spyOn(idp, 'signUp').mockRejectedValue(new CognitoError('nope', 409, 'UsernameExists'));
    const cognito = await request(createApp())
      .post('/auth/signup')
      .send({ email: 'a@b.c', password: 'Abcdefg1' });
    expect(cognito.status).toBe(409);

    jest.spyOn(idp, 'confirmSignUp').mockRejectedValue(new Error('Cognito is not configured'));
    const missing = await request(createApp()).post('/auth/confirm').send({ email: 'a@b.c', code: '1' });
    expect(missing.status).toBe(503);

    jest.spyOn(idp, 'resendConfirmation').mockRejectedValue('slow');
    const raw = await request(createApp()).post('/auth/resend').send({ email: 'a@b.c' });
    expect(raw.status).toBe(400);
    expect(raw.body.error).toBe('slow');
  });

  test('refresh, import, session redeem, and sign-out cover native and cookie paths', async () => {
    configureCognito();
    jest.spyOn(idp, 'refreshTokens').mockResolvedValue(signedTokens());
    const nativeRefresh = await request(createApp())
      .post('/auth/refresh')
      .set('x-paddleerg-native', '1')
      .send({ refreshToken: 'r', username: 'a@b.c' });
    expect(nativeRefresh.body.tokens.refreshToken).toBe('r');

    const cookieRefresh = await request(createApp())
      .post('/auth/refresh')
      .send({ refreshToken: 'r', username: 'a@b.c' });
    expect(cookieRefresh.body.status).toBe('signed_in');
    const again = await request(createApp())
      .post('/auth/refresh')
      .set('Cookie', cookieRefresh.headers['set-cookie'])
      .send({});
    expect(again.body.user.userId).toBe('user-1');

    expect((await request(createApp()).post('/auth/import').send({})).status).toBe(401);
    expect(
      (await request(createApp()).post('/auth/import').set('x-paddleerg-native', '1').send({})).status
    ).toBe(400);

    const imported = await request(createApp())
      .post('/auth/import')
      .set('Authorization', `Bearer ${token('user-1')}`)
      .send({ tokens: signedTokens() });
    expect(imported.body.status).toBe('imported');

    const mismatch = await request(createApp())
      .post('/auth/import')
      .set('Authorization', `Bearer ${token('user-1')}`)
      .send({ tokens: signedTokens('user-2') });
    expect(mismatch.status).toBe(403);

    const fromBody = await request(createApp())
      .post('/auth/import')
      .set('Authorization', `Bearer ${token('user-1')}`)
      .send({ refreshToken: 'r', idToken: signedTokens().idToken });
    expect(fromBody.body.status).toBe('imported');

    const sid = (await import('../../cognito/sessions')).createAuthSession(signedTokens());
    expect((await request(createApp()).get(`/auth/session/${sid}`)).status).toBe(400);
    const nativeSid = (await import('../../cognito/sessions')).createAuthSession(signedTokens());
    const claimed = await request(createApp())
      .post(`/auth/session/${nativeSid}/claim`)
      .set('x-paddleerg-native', '1');
    expect(claimed.body.tokens.accessToken).toBeTruthy();
    expect((await request(createApp()).post('/auth/session/missing/claim')).status).toBe(404);

    jest.spyOn(idp, 'globalSignOut').mockRejectedValue(new Error('already gone'));
    expect(
      (await request(createApp()).post('/auth/signout').send({ accessToken: token('user-1') })).status
    ).toBe(200);

    jest.spyOn(oauth, 'beginSocialAuthorize').mockImplementation(() => {
      throw new Error('domain missing');
    });
    expect((await request(createApp()).get('/auth/authorize?provider=Google')).status).toBe(400);

    jest.spyOn(idp, 'signUp').mockResolvedValue({ userConfirmed: true });
    const confirmed = await request(createApp())
      .post('/auth/signup')
      .send({ email: 'a@b.c', password: 'Abcdefg1' });
    expect(confirmed.body.status).toBe('confirmed');

    expect(
      (
        await request(createApp())
          .post('/auth/signin/passkey/complete')
          .send({ email: 'a@b.c', session: 's' })
      ).status
    ).toBe(400);

    const noId = await request(createApp())
      .post('/auth/import')
      .set('Authorization', `Bearer ${token('user-1')}`)
      .send({ refreshToken: 'r' });
    expect(noId.body.status).toBe('imported');

    expect((await request(createApp()).post('/auth/signout').send({})).status).toBe(200);
    expect((await request(createApp()).get('/auth/authorize')).status).toBe(400);
    delete process.env.CLIENT_RETURN_URL;
    expect((await request(createApp()).get('/auth/callback')).headers.location).toContain(
      'localhost:8081'
    );
    expect((await request(createApp()).get('/auth/callback?code=xyz')).headers.location).toContain(
      'invalid_state'
    );
  });
});
