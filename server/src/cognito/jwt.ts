export interface IdTokenClaims {
  email?: string;
  sub?: string;
  username?: string;
}

function decodeBase64Url(segment: string): string {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
  return Buffer.from(padded + pad, 'base64').toString('utf8');
}

/** Decode a JWT payload without verifying the signature (display claims only). */
export function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split('.');
  if (parts.length < 2 || !parts[1]) {
    throw new Error('Invalid token');
  }
  return JSON.parse(decodeBase64Url(parts[1])) as Record<string, unknown>;
}

export function claimsFromIdToken(idToken: string | undefined): IdTokenClaims {
  if (!idToken) return {};
  try {
    const payload = decodeJwtPayload(idToken);
    const email = typeof payload.email === 'string' ? payload.email : undefined;
    const sub = typeof payload.sub === 'string' ? payload.sub : undefined;
    const username =
      typeof payload['cognito:username'] === 'string'
        ? payload['cognito:username']
        : typeof payload.username === 'string'
          ? payload.username
          : email;
    return { email, sub, username };
  } catch {
    return {};
  }
}
