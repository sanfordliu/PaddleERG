import {
  isChallengeResult,
  isSignedInResult,
  tokensFromSignIn,
  userFromSignIn,
} from '@/src/auth/api';

test('sign-in helpers read tokens or a session user', () => {
  expect(isSignedInResult({ status: 'signed_in' })).toBe(true);
  expect(isChallengeResult({ status: 'challenge', session: 's', challengeName: 'EMAIL_OTP' })).toBe(
    true
  );
  expect(tokensFromSignIn({ status: 'signed_in' })).toBeNull();
  expect(
    tokensFromSignIn({
      status: 'signed_in',
      tokens: {
        accessToken: 'a',
        idToken: '',
        refreshToken: 'r',
        expiresAt: 10,
        sub: 'u1',
      },
    })?.accessToken
  ).toBe('a');
  expect(
    userFromSignIn({
      status: 'signed_in',
      user: { userId: 'u1', email: 'a@b.c', accessTokenExpiresAt: 1 },
    })?.userId
  ).toBe('u1');
  expect(userFromSignIn({ status: 'signed_in' })).toBeNull();
  expect(
    userFromSignIn({
      status: 'signed_in',
      tokens: { accessToken: 'a', idToken: '', refreshToken: 'r', expiresAt: 0 },
    })
  ).toBeNull();
  expect(
    userFromSignIn({
      status: 'signed_in',
      tokens: {
        accessToken: 'a',
        idToken: '',
        refreshToken: 'r',
        expiresAt: 20,
        sub: 'u1',
        email: 'a@b.c',
      },
    })
  ).toEqual({ userId: 'u1', email: 'a@b.c', accessTokenExpiresAt: 20_000 });
});
