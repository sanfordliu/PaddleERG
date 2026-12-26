import { beginSocialAuthorize, exchangeAuthorizationCode, takePkceVerifier } from '../oauth';

describe('cognito oauth', () => {
  const prev = { ...process.env };
  const fetchMock = jest.fn();

  beforeEach(() => {
    process.env.COGNITO_REGION = 'us-east-1';
    process.env.COGNITO_USER_POOL_ID = 'pool';
    process.env.COGNITO_CLIENT_ID = 'cid';
    process.env.COGNITO_CLIENT_SECRET = 'csecret';
    process.env.COGNITO_DOMAIN = 'paddleerg.auth.us-east-1.amazoncognito.com';
    process.env.COGNITO_REDIRECT_URI = 'http://localhost:8788/auth/callback';
    process.env.COGNITO_GOOGLE_ENABLED = 'true';
    process.env.COGNITO_APPLE_ENABLED = 'true';
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    process.env = { ...prev };
    fetchMock.mockReset();
  });

  test('beginSocialAuthorize builds a PKCE authorize URL', () => {
    const url = beginSocialAuthorize('Google');
    expect(url).toContain('https://paddleerg.auth.us-east-1.amazoncognito.com/oauth2/authorize');
    expect(url).toContain('identity_provider=Google');
    expect(url).toContain('code_challenge_method=S256');
    const state = new URL(url).searchParams.get('state');
    expect(state).toBeTruthy();
    expect(takePkceVerifier(state!)).toBeTruthy();
    expect(takePkceVerifier(state!)).toBeNull();
  });

  test('disabled providers throw', () => {
    process.env.COGNITO_GOOGLE_ENABLED = 'false';
    expect(() => beginSocialAuthorize('Google')).toThrow(/Google/);
    process.env.COGNITO_APPLE_ENABLED = 'false';
    expect(() => beginSocialAuthorize('SignInWithApple')).toThrow(/Apple/);
  });

  test('exchangeAuthorizationCode maps tokens', async () => {
    const idToken = `h.${Buffer.from(JSON.stringify({ email: 'a@b.c', sub: 's' })).toString('base64url')}.s`;
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'a',
        id_token: idToken,
        refresh_token: 'r',
        expires_in: 30,
      }),
    });
    const tokens = await exchangeAuthorizationCode('code', 'verifier');
    expect(tokens.email).toBe('a@b.c');
    expect(tokens.accessToken).toBe('a');
  });
});
