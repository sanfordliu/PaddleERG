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
import * as idp from '../../cognito/idp';
import * as oauth from '../../cognito/oauth';
import { createAuthSession } from '../../cognito/sessions';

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
  process.env.COGNITO_APPLE_ENABLED = 'false';
  process.env.CLIENT_RETURN_URL = 'http://app.test';
  trustTestKeys();
}

describe('auth routes', () => {
  const prev = { ...process.env };

  afterEach(() => {
    process.env = { ...prev };
    jest.restoreAllMocks();
  });

  test('GET /auth/config hides every method when Cognito is unconfigured', async () => {
    delete process.env.COGNITO_CLIENT_SECRET;
    const res = await request(createApp()).get('/auth/config');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      configured: false,
      methods: { email: false, google: false, apple: false, passkey: false },
    });
  });

  test('POST /auth/signup rejects bad input and unconfigured server', async () => {
    delete process.env.COGNITO_CLIENT_ID;
    expect((await request(createApp()).post('/auth/signup').send({ email: 'a@b.c' })).status).toBe(503);

    configureCognito();
    expect((await request(createApp()).post('/auth/signup').send({ email: 'nope' })).status).toBe(400);
    expect(
      (await request(createApp()).post('/auth/signup').send({ email: 'a@b.c', password: 'weak' })).status
    ).toBe(400);
  });

  test('email password and OTP routes proxy Cognito', async () => {
    configureCognito();
    jest.spyOn(idp, 'signUp').mockResolvedValue({ userConfirmed: false });
    const signup = await request(createApp())
      .post('/auth/signup')
      .send({ email: 'a@b.c', password: 'Abcdefg1' });
    expect(signup.body.status).toBe('confirm_required');

    jest.spyOn(idp, 'signInWithPassword').mockResolvedValue({
      kind: 'tokens',
      tokens: signedTokens(),
    });
    const signin = await request(createApp())
      .post('/auth/signin/password')
      .send({ email: 'a@b.c', password: 'Abcdefg1' });
    expect(signin.body.status).toBe('signed_in');
    expect(signin.body.user?.userId).toBeTruthy();

    jest.spyOn(idp, 'startEmailOtp').mockResolvedValue({
      kind: 'challenge',
      challenge: { challengeName: 'EMAIL_OTP', session: 'sess', challengeParameters: {} },
    });
    const otp = await request(createApp()).post('/auth/signin/email-otp').send({ email: 'a@b.c' });
    expect(otp.body.challengeName).toBe('EMAIL_OTP');
  });

  test('social authorize requires enabled providers', async () => {
    configureCognito();
    const bad = await request(createApp()).get('/auth/authorize?provider=Facebook');
    expect(bad.status).toBe(400);

    jest.spyOn(oauth, 'beginSocialAuthorize').mockReturnValue('https://cognito.example/oauth2/authorize');
    const google = await request(createApp()).get('/auth/authorize?provider=Google');
    expect(google.status).toBe(302);
    expect(google.headers.location).toContain('https://cognito.example/oauth2/authorize');
  });

  test('callback exchanges code and session is one-time', async () => {
    configureCognito();
    jest.spyOn(oauth, 'peekPkceNative').mockReturnValue(false);
    jest.spyOn(oauth, 'takePkceSession').mockReturnValue({ verifier: 'verifier', native: false });
    jest.spyOn(oauth, 'exchangeAuthorizationCode').mockResolvedValue({
      ...signedTokens('oauth'),
    });
    const cb = await request(createApp()).get('/auth/callback?code=xyz&state=s1');
    expect(cb.status).toBe(302);
    expect(cb.headers.location).toMatch(/^http:\/\/app\.test\/auth-callback\?sid=/);

    const app = createApp();
    const nativeSid = createAuthSession(signedTokens('native'));
    expect(
      (await request(app).get(`/auth/session/${nativeSid}`).set('x-paddleerg-native', '1')).status
    ).toBe(200);

    const cookieSid = createAuthSession(signedTokens('cookie'));
    expect((await request(app).post(`/auth/session/${cookieSid}/claim`)).body.status).toBe(
      'signed_in'
    );
    expect((await request(app).get(`/auth/session/${cookieSid}`)).status).toBe(404);
  });

  test('callback maps missing code and invalid state', async () => {
    configureCognito();
    const missing = await request(createApp()).get('/auth/callback');
    expect(missing.headers.location).toContain('missing_code');
    const state = await request(createApp()).get('/auth/callback?code=xyz&state=nope');
    expect(state.headers.location).toContain('invalid_state');
  });

  test('callback hides token exchange errors', async () => {
    configureCognito();
    jest.spyOn(oauth, 'peekPkceNative').mockReturnValue(false);
    jest.spyOn(oauth, 'takePkceSession').mockReturnValue({ verifier: 'verifier', native: false });
    jest.spyOn(oauth, 'exchangeAuthorizationCode').mockRejectedValue(new Error('cognito secret leaked'));
    const res = await request(createApp()).get('/auth/callback?code=xyz&state=s1');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('http://app.test/auth-callback?error=sign_in_failed');
    expect(res.headers.location).not.toContain('cognito');
  });

  test('configured /auth/config reports social flags', async () => {
    configureCognito();
    process.env.COGNITO_GOOGLE_ENABLED = 'false';
    process.env.COGNITO_APPLE_ENABLED = 'false';
    const cognitoOnly = await request(createApp()).get('/auth/config');
    expect(cognitoOnly.body).toEqual({
      configured: true,
      methods: { email: true, google: false, apple: false, passkey: true },
    });

    process.env.COGNITO_GOOGLE_ENABLED = 'true';
    process.env.COGNITO_APPLE_ENABLED = 'false';
    const googleOnly = await request(createApp()).get('/auth/config');
    expect(googleOnly.body.methods).toEqual({
      email: true,
      google: true,
      apple: false,
      passkey: true,
    });

    process.env.COGNITO_GOOGLE_ENABLED = 'true';
    process.env.COGNITO_APPLE_ENABLED = 'true';
    const everything = await request(createApp()).get('/auth/config');
    expect(everything.body).toEqual({
      configured: true,
      methods: { email: true, google: true, apple: true, passkey: true },
    });
  });

  test('confirm, OTP confirm, passkey, refresh, forgot, register, signout', async () => {
    configureCognito();
    jest.spyOn(idp, 'confirmSignUp').mockResolvedValue();
    jest.spyOn(idp, 'resendConfirmation').mockResolvedValue();
    jest.spyOn(idp, 'confirmEmailOtp').mockResolvedValue({
      kind: 'tokens',
      tokens: signedTokens(),
    });
    jest.spyOn(idp, 'startPasskeySignIn').mockResolvedValue({
      kind: 'challenge',
      challenge: {
        challengeName: 'WEB_AUTHN',
        session: 'sess',
        challengeParameters: { CREDENTIAL_REQUEST_OPTIONS: '{}' },
      },
    });
    jest.spyOn(idp, 'completePasskeySignIn').mockResolvedValue({
      kind: 'tokens',
      tokens: signedTokens(),
    });
    jest.spyOn(idp, 'refreshTokens').mockResolvedValue({
      ...signedTokens(),
      refreshToken: 'r',
    });
    jest.spyOn(idp, 'forgotPassword').mockResolvedValue();
    jest.spyOn(idp, 'confirmForgotPassword').mockResolvedValue();
    jest.spyOn(idp, 'startWebAuthnRegistration').mockResolvedValue({ challenge: 'x' });
    jest.spyOn(idp, 'completeWebAuthnRegistration').mockResolvedValue();
    jest.spyOn(idp, 'listWebAuthnCredentials').mockResolvedValue([
      {
        credentialId: 'cred-1',
        friendlyName: 'Phone',
        createdAt: 1736293876,
        authenticatorAttachment: 'platform',
      },
    ]);
    jest.spyOn(idp, 'deleteWebAuthnCredential').mockResolvedValue();
    jest.spyOn(idp, 'globalSignOut').mockResolvedValue();

    const app = createApp();
    expect((await request(app).post('/auth/confirm').send({ email: 'a@b.c', code: '1' })).status).toBe(200);
    expect((await request(app).post('/auth/resend').send({ email: 'a@b.c' })).status).toBe(200);
    expect(
      (
        await request(app)
          .post('/auth/signin/email-otp/confirm')
          .send({ email: 'a@b.c', session: 's', code: '1' })
      ).body.status
    ).toBe('signed_in');
    expect((await request(app).post('/auth/signin/passkey').send({ email: 'a@b.c' })).body.challengeName).toBe(
      'WEB_AUTHN'
    );
    const uuid = '54a844a8-40b1-70c7-ead4-618fd22124c2';
    expect((await request(app).post('/auth/signin/passkey').send({ username: uuid })).body.challengeName).toBe(
      'WEB_AUTHN'
    );
    expect(idp.startPasskeySignIn).toHaveBeenCalledWith(uuid);
    const probeStart = await request(app)
      .post('/auth/signin/passkey')
      .send({
        username: uuid,
        credential: { id: 'probe', response: { signature: 'not-a-login' } },
      });
    expect(probeStart.body.status).toBe('challenge');
    expect(probeStart.body.tokens).toBeUndefined();
    expect(idp.completePasskeySignIn).not.toHaveBeenCalled();
    expect(
      (
        await request(app)
          .post('/auth/signin/passkey/complete')
          .send({ email: 'a@b.c', session: 's', credential: { id: 'c' } })
      ).body.status
    ).toBe('signed_in');
    expect(
      (
        await request(app)
          .post('/auth/signin/passkey/complete')
          .send({ username: uuid, session: 's', credential: { id: 'c' } })
      ).body.status
    ).toBe('signed_in');
    expect(idp.completePasskeySignIn).toHaveBeenCalledWith(uuid, 's', { id: 'c' });
    expect(
      (await request(app).post('/auth/refresh').send({ refreshToken: 'r', username: 'a@b.c' })).status
    ).toBe(200);
    expect((await request(app).post('/auth/forgot').send({ email: 'a@b.c' })).status).toBe(200);
    expect(
      (
        await request(app)
          .post('/auth/forgot/confirm')
          .send({ email: 'a@b.c', code: '1', password: 'Abcdefg1' })
      ).status
    ).toBe(200);
    expect(
      (await request(app).post('/auth/passkey/register/start').send({ accessToken: token('user-1') })).body
        .credentialCreationOptions
    ).toEqual({ challenge: 'x' });
    expect(
      (
        await request(app)
          .post('/auth/passkey/register/complete')
          .send({ accessToken: token('user-1'), credential: { id: 'c' } })
      ).status
    ).toBe(200);
    expect((await request(app).post('/auth/passkey/register/start').send({})).status).toBe(401);
    expect(
      (await request(app).post('/auth/passkey/register/start').send({ accessToken: 'not-a-token' })).status
    ).toBe(401);
    expect(
      (await request(app).post('/auth/passkey/list').send({ accessToken: token('user-1') })).body.credentials
    ).toEqual([
      {
        credentialId: 'cred-1',
        friendlyName: 'Phone',
        createdAt: 1736293876,
        authenticatorAttachment: 'platform',
      },
    ]);
    expect((await request(app).post('/auth/passkey/list').send({})).status).toBe(401);
    expect(
      (await request(app).post('/auth/passkey/revoke').send({ accessToken: token('user-1'), credentialId: 'cred-1' }))
        .body.status
    ).toBe('revoked');
    expect((await request(app).post('/auth/passkey/revoke').send({ accessToken: token('user-1') })).status).toBe(400);
    expect(
      (await request(app).post('/auth/passkey/revoke').send({ credentialId: 'cred-1' })).status
    ).toBe(401);
    expect((await request(app).post('/auth/signout').send({ accessToken: token('user-1') })).status).toBe(200);
  });

  test('callback error query redirects to the client', async () => {
    configureCognito();
    const res = await request(createApp()).get('/auth/callback?error=access_denied');
    expect(res.headers.location).toBe('http://app.test/auth-callback?error=access_denied');
  });

  test('passkey register reads the browser session cookie', async () => {
    configureTestCognito();
    trustTestKeys();
    _clearAllBrowserSessions();
    const start = jest.spyOn(idp, 'startWebAuthnRegistration').mockResolvedValue({ challenge: 'cookie' });
    const complete = jest.spyOn(idp, 'completeWebAuthnRegistration').mockResolvedValue();
    const list = jest.spyOn(idp, 'listWebAuthnCredentials').mockResolvedValue([]);
    const revoke = jest.spyOn(idp, 'deleteWebAuthnCredential').mockResolvedValue();

    const access = token('user-1');
    const sid = createAuthSession({
      accessToken: access,
      idToken: token('user-1', { email: 'a@b.c', token_use: 'id', aud: 'test-client-id' }),
      refreshToken: 'r',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    const agent = request.agent(createApp());
    expect((await agent.post(`/auth/session/${sid}/claim`)).body.status).toBe('signed_in');

    expect((await agent.post('/auth/passkey/register/start').send({})).body.credentialCreationOptions).toEqual({
      challenge: 'cookie',
    });
    expect(start).toHaveBeenCalledWith(access);
    expect(
      (await agent.post('/auth/passkey/register/complete').send({ credential: { id: 'c' } })).status
    ).toBe(200);
    expect(complete).toHaveBeenCalledWith(access, { id: 'c' });
    expect((await agent.post('/auth/passkey/list').send({})).body.credentials).toEqual([]);
    expect(list).toHaveBeenCalledWith(access);
    expect(
      (await agent.post('/auth/passkey/revoke').send({ credentialId: 'cred-1' })).body.status
    ).toBe('revoked');
    expect(revoke).toHaveBeenCalledWith(access, 'cred-1');
    _clearAllBrowserSessions();
  });
});
