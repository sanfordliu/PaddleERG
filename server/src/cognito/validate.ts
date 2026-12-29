const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTROL_RE = /[\u0000-\u001F\u007F]/;
/** Cognito username maximum length. */
const COGNITO_USERNAME_MAX = 128;

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 256) return null;
  return email;
}

/**
 * Passkey start/complete may use a normalized email or a Cognito username.
 * Email-code, password, and social routes must keep using normalizeEmail.
 * Cognito `sub` is not a strict RFC UUID, so this does not enforce UUID syntax.
 */
export function normalizePasskeyUsername(value: unknown): string | null {
  const email = normalizeEmail(value);
  if (email) return email;
  if (typeof value !== 'string') return null;
  const username = value.trim();
  if (!username || username.length > COGNITO_USERNAME_MAX) return null;
  if (CONTROL_RE.test(username) || /\s/.test(username) || username.includes('@')) return null;
  return username;
}

/** Reads a passkey identifier from `username` or the legacy `email` field. */
export function passkeyUsernameFromBody(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as { username?: unknown; email?: unknown };
  return normalizePasskeyUsername(record.username ?? record.email);
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} is required`);
  }
  return value.trim();
}

export function passwordMeetsPolicy(password: string): boolean {
  return (
    password.length >= 8 &&
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password) &&
    /[0-9]/.test(password)
  );
}
