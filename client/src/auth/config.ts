import { Platform } from 'react-native';
import { apiUrl } from '@/src/strava/config';
import type { AuthConfig } from '@/src/auth/api';

export type SocialProvider = 'Google' | 'SignInWithApple';

export const HIDDEN_AUTH_METHODS: AuthConfig['methods'] = {
  email: false,
  google: false,
  apple: false,
  passkey: false,
};

/** Sign-in entry points appear only after the server reports Cognito is configured. */
export function signInAvailable(config: AuthConfig | null | undefined): boolean {
  return Boolean(config?.configured);
}

/** Methods to render. Unconfigured or missing config hides every method. */
export function visibleAuthMethods(
  config: AuthConfig | null | undefined
): AuthConfig['methods'] {
  if (!config?.configured) return HIDDEN_AUTH_METHODS;
  return {
    email: Boolean(config.methods.email),
    google: Boolean(config.methods.google),
    apple: Boolean(config.methods.apple),
    passkey: Boolean(config.methods.passkey),
  };
}

export function authAuthorizeUrl(provider: SocialProvider): string {
  const params = new URLSearchParams({ provider });
  if (Platform.OS !== 'web') params.set('client', 'native');
  return `${apiUrl('/auth/authorize')}?${params.toString()}`;
}

export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

export function passwordMeetsPolicy(password: string): boolean {
  return (
    password.length >= 8 &&
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password) &&
    /[0-9]/.test(password)
  );
}
