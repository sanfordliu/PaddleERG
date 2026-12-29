import { isValidEmail } from '@/src/auth/config';

const CONTROL_RE = /[\u0000-\u001F\u007F]/;
const COGNITO_USERNAME_MAX = 128;

/** Email or Cognito username recovered for a passkey start. */
export function normalizePasskeyIdentifier(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (isValidEmail(trimmed)) return trimmed.toLowerCase();
  if (trimmed.length > COGNITO_USERNAME_MAX) return null;
  if (CONTROL_RE.test(trimmed) || /\s/.test(trimmed) || trimmed.includes('@')) return null;
  return trimmed;
}

/**
 * Decode a WebAuthn userHandle as Cognito's username or email.
 * Cognito stores the UTF-8 username in user.id; the probe only recovers that identifier.
 */
export function usernameFromUserHandle(handle: ArrayBuffer | null | undefined): string | null {
  if (!handle || handle.byteLength === 0) return null;
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(handle);
    return normalizePasskeyIdentifier(decoded);
  } catch {
    return null;
  }
}

export type PasskeyUsernameResolution =
  | { source: 'typed-email'; username: string }
  | { source: 'remembered-email'; username: string }
  | { source: 'probe'; username: string };

/**
 * Resolve the Cognito username for passkey sign-in.
 * Typed email wins, then a remembered email, then a discoverable probe.
 */
export async function resolvePasskeyUsername(options: {
  typedEmail?: string;
  rememberedEmail?: string | null;
  probe: () => Promise<string>;
}): Promise<PasskeyUsernameResolution> {
  const typed = options.typedEmail?.trim() ?? '';
  if (typed && isValidEmail(typed)) {
    return { source: 'typed-email', username: typed.toLowerCase() };
  }
  const remembered = normalizePasskeyIdentifier(options.rememberedEmail ?? null);
  if (remembered && isValidEmail(remembered)) {
    return { source: 'remembered-email', username: remembered };
  }
  const probed = normalizePasskeyIdentifier(await options.probe());
  if (!probed) {
    throw new Error('No passkey account was found. Sign in with email instead.');
  }
  return { source: 'probe', username: probed };
}
