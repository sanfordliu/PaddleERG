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

function claimString(payload: Record<string, unknown> | null, key: string): string | undefined {
  const value = payload?.[key];
  return typeof value === 'string' && value ? value : undefined;
}

function payloadFromToken(token: string | undefined): Record<string, unknown> | null {
  if (!token) return null;
  try {
    return decodeJwtPayload(token);
  } catch {
    return null;
  }
}

export function claimsFromIdToken(idToken: string | undefined): IdTokenClaims {
  if (!idToken) return {};
  try {
    const payload = decodeJwtPayload(idToken);
    const email = typeof payload.email === 'string' ? payload.email : undefined;
    const sub = typeof payload.sub === 'string' ? payload.sub : undefined;
    // Cognito username is cognito:username (or username). Email is a sign-in alias when
    // the pool uses username_attributes, and must not be treated as the username.
    const username = claimString(payload, 'cognito:username') ?? claimString(payload, 'username');
    return { email, sub, username };
  } catch {
    return {};
  }
}

/**
 * Username Cognito expects in a REFRESH_TOKEN_AUTH SECRET_HASH.
 * Sign-in hashes the value the user typed (often email). Refresh hashes the pool
 * username: cognito:username / access-token username, then sub. Email is last,
 * for pools whose Cognito username is the email address.
 */
export function refreshUsernameFromTokens(
  tokens: {
    idToken?: string;
    accessToken?: string;
    username?: string;
    sub?: string;
    email?: string;
  },
  fallbackUserId?: string | null,
): string | null {
  const id = payloadFromToken(tokens.idToken);
  const access = payloadFromToken(tokens.accessToken);
  const fromJwt =
    claimString(id, 'cognito:username') ??
    claimString(access, 'username') ??
    claimString(id, 'username');
  if (fromJwt) return fromJwt;

  const email =
    (typeof tokens.email === 'string' && tokens.email ? tokens.email : undefined) ??
    claimString(id, 'email');
  const storedUsername =
    typeof tokens.username === 'string' && tokens.username ? tokens.username : undefined;
  // A stored username that is only the email may be a sign-in alias, not the pool username.
  if (storedUsername && storedUsername !== email) return storedUsername;

  return (
    claimString(access, 'sub') ??
    claimString(id, 'sub') ??
    (typeof tokens.sub === 'string' && tokens.sub ? tokens.sub : undefined) ??
    (typeof fallbackUserId === 'string' && fallbackUserId ? fallbackUserId : undefined) ??
    storedUsername ??
    email ??
    null
  );
}
