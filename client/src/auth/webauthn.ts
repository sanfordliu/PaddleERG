/** Browser/WebAuthn helpers for Cognito passkeys. Native apps need a development build. */

import { usernameFromUserHandle } from '@/src/auth/passkeyUsername';

export function isWebAuthnAvailable(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    typeof (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential === 'function' &&
    typeof navigator !== 'undefined' &&
    !!navigator.credentials
  );
}

function bufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBuffer(value: string): ArrayBuffer {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
  const binary = atob(padded + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function decodeIfString(value: unknown): unknown {
  return typeof value === 'string' ? base64UrlToBuffer(value) : value;
}

function mapCredentialList(
  list: unknown
): PublicKeyCredentialDescriptor[] | undefined {
  if (!Array.isArray(list)) return undefined;
  return list.map((item) => {
    const cred = item as PublicKeyCredentialDescriptor & { id: unknown };
    return {
      ...cred,
      id: decodeIfString(cred.id) as BufferSource,
    };
  });
}

export function toCreationOptions(raw: unknown): PublicKeyCredentialCreationOptions {
  const options = raw as Record<string, unknown>;
  const user = (options.user ?? {}) as Record<string, unknown>;
  return {
    ...(options as unknown as PublicKeyCredentialCreationOptions),
    challenge: decodeIfString(options.challenge) as BufferSource,
    user: {
      ...(user as unknown as PublicKeyCredentialUserEntity),
      id: decodeIfString(user.id) as BufferSource,
    },
    excludeCredentials: mapCredentialList(options.excludeCredentials),
  };
}

export function toRequestOptions(raw: unknown): PublicKeyCredentialRequestOptions {
  const options = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>;
  return {
    ...(options as unknown as PublicKeyCredentialRequestOptions),
    challenge: decodeIfString(options.challenge) as BufferSource,
    allowCredentials: mapCredentialList(options.allowCredentials),
  };
}

export function credentialToJson(credential: PublicKeyCredential): Record<string, unknown> {
  const response = credential.response;
  const base: Record<string, unknown> = {
    id: credential.id,
    rawId: bufferToBase64Url(credential.rawId),
    type: credential.type,
    clientExtensionResults: credential.getClientExtensionResults(),
  };
  if ('attestationObject' in response) {
    const created = response as AuthenticatorAttestationResponse;
    base.response = {
      clientDataJSON: bufferToBase64Url(created.clientDataJSON),
      attestationObject: bufferToBase64Url(created.attestationObject),
      transports: typeof created.getTransports === 'function' ? created.getTransports() : [],
    };
  } else {
    const asserted = response as AuthenticatorAssertionResponse;
    base.response = {
      clientDataJSON: bufferToBase64Url(asserted.clientDataJSON),
      authenticatorData: bufferToBase64Url(asserted.authenticatorData),
      signature: bufferToBase64Url(asserted.signature),
      userHandle: asserted.userHandle ? bufferToBase64Url(asserted.userHandle) : null,
    };
  }
  return base;
}

export async function createPasskey(options: unknown): Promise<Record<string, unknown>> {
  if (!isWebAuthnAvailable()) {
    throw new Error('Passkeys need a browser with WebAuthn support.');
  }
  const credential = (await navigator.credentials.create({
    publicKey: toCreationOptions(options),
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('Passkey registration was cancelled');
  return credentialToJson(credential);
}

export async function getPasskey(options: unknown): Promise<Record<string, unknown>> {
  if (!isWebAuthnAvailable()) {
    throw new Error('Passkeys need a browser with WebAuthn support.');
  }
  const credential = (await navigator.credentials.get({
    publicKey: toRequestOptions(options),
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('Passkey sign-in was cancelled');
  return credentialToJson(credential);
}

export const NO_DISCOVERABLE_PASSKEY =
  'No passkey was found on this device. Sign in with email instead.';

export const PASSKEY_PROBE_CANCELLED = 'Passkey sign-in was cancelled';

function passkeyRpId(): string {
  if (typeof location !== 'undefined' && location.hostname) return location.hostname;
  throw new Error('Passkeys need a browser with WebAuthn support.');
}

function randomChallenge(): BufferSource {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytes;
}

/**
 * Discoverable passkey probe. Recovers a username from userHandle only.
 * The assertion is discarded and must never be sent to the server.
 */
export async function probeDiscoverablePasskeyUsername(): Promise<string> {
  if (!isWebAuthnAvailable()) {
    throw new Error('Passkeys need a browser with WebAuthn support.');
  }
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey: {
        challenge: randomChallenge(),
        rpId: passkeyRpId(),
        allowCredentials: [],
        userVerification: 'required',
      },
    })) as PublicKeyCredential | null;
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    if (name === 'NotAllowedError' || name === 'AbortError') {
      throw new Error(PASSKEY_PROBE_CANCELLED);
    }
    throw e instanceof Error ? e : new Error(NO_DISCOVERABLE_PASSKEY);
  }
  if (!credential) throw new Error(PASSKEY_PROBE_CANCELLED);
  const asserted = credential.response as AuthenticatorAssertionResponse;
  const username = usernameFromUserHandle(asserted.userHandle);
  if (!username) throw new Error(NO_DISCOVERABLE_PASSKEY);
  return username;
}

export const NO_PASSKEY_ON_ACCOUNT =
  'This account has no passkey yet. Sign in another way, then add a passkey.';

export const MISSING_PASSKEY_REQUEST_OPTIONS =
  'Cognito did not return passkey request options';

function credentialRequestOptions(
  challengeParameters: Record<string, string> | undefined
): string | undefined {
  if (!challengeParameters) return undefined;
  return (
    challengeParameters.CREDENTIAL_REQUEST_OPTIONS ??
    challengeParameters.credentialRequestOptions
  );
}

export function passkeyRequestFromChallenge(
  challengeParameters: Record<string, string>
): unknown {
  const raw = credentialRequestOptions(challengeParameters);
  if (!raw) {
    throw new Error(MISSING_PASSKEY_REQUEST_OPTIONS);
  }
  return raw;
}

/** Cognito offered passkey sign-in for this account. */
function cognitoOfferedPasskey(
  challengeName: string,
  availableChallenges?: readonly string[]
): boolean {
  return challengeName === 'WEB_AUTHN' || Boolean(availableChallenges?.includes('WEB_AUTHN'));
}

/**
 * Options for a passkey sign-in start. SELECT_CHALLENGE without WEB_AUTHN means
 * the account has no passkey Cognito will use. WEB_AUTHN without options is a
 * missing challenge, not a missing passkey.
 */
export function passkeyOptionsFromSignInResult(result: {
  challengeName: string;
  challengeParameters?: Record<string, string>;
  availableChallenges?: string[];
}): unknown {
  if (result.challengeName === 'WEB_AUTHN') {
    return passkeyRequestFromChallenge(result.challengeParameters ?? {});
  }
  if (!cognitoOfferedPasskey(result.challengeName, result.availableChallenges)) {
    throw new Error(NO_PASSKEY_ON_ACCOUNT);
  }
  const raw = credentialRequestOptions(result.challengeParameters);
  if (!raw) {
    throw new Error(MISSING_PASSKEY_REQUEST_OPTIONS);
  }
  return raw;
}
