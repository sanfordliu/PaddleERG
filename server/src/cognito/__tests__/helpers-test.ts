import { secretHash } from '../secretHash';
import { claimsFromIdToken, decodeJwtPayload, refreshUsernameFromTokens } from '../jwt';
import {
  normalizeEmail,
  normalizePasskeyUsername,
  passkeyUsernameFromBody,
  passwordMeetsPolicy,
  requireString,
} from '../validate';
import { isCognitoConfigured, getCognitoConfig } from '../config';
import { createAuthSession, takeAuthSession } from '../sessions';
import { createPkcePair, isSocialProvider } from '../oauth';

function unsignedJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

describe('cognito helpers', () => {
  const prev = { ...process.env };

  afterEach(() => {
    process.env = { ...prev };
  });

  test('secretHash is stable base64', () => {
    const a = secretHash('user@example.com', 'client', 'secret');
    const b = secretHash('user@example.com', 'client', 'secret');
    expect(a).toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(secretHash('other@example.com', 'client', 'secret')).not.toBe(a);
  });

  test('decodeJwtPayload reads claims', () => {
    const token = unsignedJwt({ email: 'a@b.c', sub: 'sub-1', 'cognito:username': 'a@b.c' });
    expect(decodeJwtPayload(token).email).toBe('a@b.c');
    expect(claimsFromIdToken(token)).toEqual({
      email: 'a@b.c',
      sub: 'sub-1',
      username: 'a@b.c',
    });
    expect(claimsFromIdToken(undefined)).toEqual({});
    expect(claimsFromIdToken('not-a-jwt')).toEqual({});
    expect(claimsFromIdToken(unsignedJwt({ email: 'a@b.c', sub: 'uuid-1' }))).toEqual({
      email: 'a@b.c',
      sub: 'uuid-1',
      username: undefined,
    });
  });

  test('refresh username uses Cognito username, not the email alias', () => {
    const uuid = '34e81438-c061-708b-b79e-f51c55f0da59';
    const idToken = unsignedJwt({
      email: 'a@b.c',
      sub: uuid,
      'cognito:username': uuid,
    });
    const accessToken = unsignedJwt({ sub: uuid, username: uuid });
    expect(
      refreshUsernameFromTokens({
        idToken,
        accessToken,
        username: 'a@b.c',
        email: 'a@b.c',
      })
    ).toBe(uuid);

    const emailUsername = unsignedJwt({
      email: 'a@b.c',
      sub: 'sub-email-pool',
      'cognito:username': 'a@b.c',
    });
    expect(
      refreshUsernameFromTokens({
        idToken: emailUsername,
        accessToken: unsignedJwt({ sub: 'sub-email-pool', username: 'a@b.c' }),
      })
    ).toBe('a@b.c');

    expect(
      refreshUsernameFromTokens(
        {
          idToken: unsignedJwt({ email: 'a@b.c' }),
          accessToken: unsignedJwt({}),
          username: 'a@b.c',
          email: 'a@b.c',
        },
        uuid
      )
    ).toBe(uuid);
  });

  test('email and password validation', () => {
    expect(normalizeEmail('  User@Example.COM ')).toBe('user@example.com');
    expect(normalizeEmail('nope')).toBeNull();
    expect(normalizeEmail(12)).toBeNull();
    expect(normalizePasskeyUsername('  User@Example.COM ')).toBe('user@example.com');
    expect(normalizePasskeyUsername('54a844a8-40b1-70c7-ead4-618fd22124c2')).toBe(
      '54a844a8-40b1-70c7-ead4-618fd22124c2'
    );
    expect(normalizePasskeyUsername('nope')).toBe('nope');
    expect(normalizePasskeyUsername('bad user')).toBeNull();
    expect(normalizePasskeyUsername('bad\nuser')).toBeNull();
    expect(normalizePasskeyUsername('user@')).toBeNull();
    expect(normalizePasskeyUsername('')).toBeNull();
    expect(normalizePasskeyUsername('x'.repeat(129))).toBeNull();
    expect(passkeyUsernameFromBody({ username: '54a844a8-40b1-70c7-ead4-618fd22124c2' })).toBe(
      '54a844a8-40b1-70c7-ead4-618fd22124c2'
    );
    expect(passkeyUsernameFromBody({ email: 'A@B.C' })).toBe('a@b.c');
    expect(passkeyUsernameFromBody({})).toBeNull();
    expect(passwordMeetsPolicy('Abcdefg1')).toBe(true);
    expect(passwordMeetsPolicy('short')).toBe(false);
    expect(requireString('  x  ', 'field')).toBe('x');
    expect(() => requireString('', 'field')).toThrow(/required/);
  });

  test('config detects missing env', () => {
    delete process.env.COGNITO_REGION;
    delete process.env.COGNITO_USER_POOL_ID;
    delete process.env.COGNITO_CLIENT_ID;
    delete process.env.COGNITO_CLIENT_SECRET;
    delete process.env.COGNITO_DOMAIN;
    expect(isCognitoConfigured()).toBe(false);
    expect(() => getCognitoConfig()).toThrow(/not configured/);

    process.env.COGNITO_REGION = 'us-east-1';
    process.env.COGNITO_USER_POOL_ID = 'pool';
    process.env.COGNITO_CLIENT_ID = 'cid';
    process.env.COGNITO_CLIENT_SECRET = 'csecret';
    process.env.COGNITO_DOMAIN = 'https://paddleerg.auth.us-east-1.amazoncognito.com/';
    process.env.COGNITO_GOOGLE_ENABLED = 'true';
    const config = getCognitoConfig();
    expect(config.domain).toBe('paddleerg.auth.us-east-1.amazoncognito.com');
    expect(config.googleEnabled).toBe(true);
    expect(isCognitoConfigured()).toBe(true);
  });

  test('auth session is one-time', () => {
    const sid = createAuthSession({
      accessToken: 'a',
      idToken: 'i',
      refreshToken: 'r',
      expiresAt: 1,
    });
    expect(takeAuthSession(sid)?.accessToken).toBe('a');
    expect(takeAuthSession(sid)).toBeNull();
    expect(takeAuthSession('missing')).toBeNull();
  });

  test('pkce and social provider helpers', () => {
    const pair = createPkcePair();
    expect(pair.verifier.length).toBeGreaterThan(20);
    expect(pair.challenge.length).toBeGreaterThan(20);
    expect(isSocialProvider('Google')).toBe(true);
    expect(isSocialProvider('SignInWithApple')).toBe(true);
    expect(isSocialProvider('Facebook')).toBe(false);
  });
});
