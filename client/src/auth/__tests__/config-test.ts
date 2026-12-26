import { authAuthorizeUrl, isValidEmail, passwordMeetsPolicy } from '@/src/auth/config';
import { API_URL } from '@/src/strava/config';

describe('auth client config', () => {
  test('validates email and password policy', () => {
    expect(isValidEmail('rider@example.com')).toBe(true);
    expect(isValidEmail('nope')).toBe(false);
    expect(passwordMeetsPolicy('Abcdefg1')).toBe(true);
    expect(passwordMeetsPolicy('password')).toBe(false);
  });

  test('social authorize URL stays on the API origin', () => {
    expect(authAuthorizeUrl('Google')).toBe(`${API_URL}/auth/authorize?provider=Google`);
    expect(authAuthorizeUrl('SignInWithApple')).toContain('provider=SignInWithApple');
  });
});
