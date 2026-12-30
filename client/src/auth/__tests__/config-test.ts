import { Platform } from 'react-native';
import {
  authAuthorizeUrl,
  isValidEmail,
  passwordMeetsPolicy,
  signInAvailable,
  visibleAuthMethods,
} from '@/src/auth/config';
import { API_URL } from '@/src/strava/config';

describe('auth client config', () => {
  test('validates email and password policy', () => {
    expect(isValidEmail('rider@example.com')).toBe(true);
    expect(isValidEmail('nope')).toBe(false);
    expect(passwordMeetsPolicy('Abcdefg1')).toBe(true);
    expect(passwordMeetsPolicy('password')).toBe(false);
  });

  test('social authorize URL stays on the API origin', () => {
    const { OS } = Platform;
    Platform.OS = 'web';
    expect(authAuthorizeUrl('Google')).toBe(`${API_URL}/auth/authorize?provider=Google`);
    expect(authAuthorizeUrl('SignInWithApple')).toContain('provider=SignInWithApple');
    Platform.OS = 'ios';
    expect(authAuthorizeUrl('Google')).toContain('client=native');
    Platform.OS = OS;
  });

  test('hides sign-in when Cognito is unconfigured', () => {
    const unconfigured = {
      configured: false,
      methods: { email: true, google: true, apple: true, passkey: true },
    };
    expect(signInAvailable(null)).toBe(false);
    expect(signInAvailable(unconfigured)).toBe(false);
    expect(visibleAuthMethods(unconfigured)).toEqual({
      email: false,
      google: false,
      apple: false,
      passkey: false,
    });
  });

  test('shows only methods the server enables', () => {
    const cognitoOnly = {
      configured: true,
      methods: { email: true, google: false, apple: false, passkey: true },
    };
    expect(signInAvailable(cognitoOnly)).toBe(true);
    expect(visibleAuthMethods(cognitoOnly)).toEqual(cognitoOnly.methods);

    const everything = {
      configured: true,
      methods: { email: true, google: true, apple: true, passkey: true },
    };
    expect(visibleAuthMethods(everything)).toEqual(everything.methods);
  });
});
