import { apiUrl } from '@/src/strava/config';

export type SocialProvider = 'Google' | 'SignInWithApple';

export function authAuthorizeUrl(provider: SocialProvider): string {
  const params = new URLSearchParams({ provider });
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
