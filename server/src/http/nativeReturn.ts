import type { Request } from 'express';

export const NATIVE_APP_SCHEME = 'paddleerg';

/** Native apps ask for a paddleerg:// return. Anything else stays on the web client. */
export function wantsNativeClientReturn(req: Request): boolean {
  return req.query.client === 'native';
}

export function nativeClientReturnUrl(
  path: 'auth-callback' | 'strava-callback',
  params: URLSearchParams
): string {
  const qs = params.toString();
  return `${NATIVE_APP_SCHEME}://${path}${qs ? `?${qs}` : ''}`;
}

export function webClientReturnUrl(base: string, params: URLSearchParams): string {
  const qs = params.toString();
  return `${base}${qs ? `?${qs}` : ''}`;
}
