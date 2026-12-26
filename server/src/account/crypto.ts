import crypto from 'crypto';
import { AccountError } from './errors';

const VERSION = 1;

function requireKey(): Buffer {
  const raw = process.env.TOKEN_ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new AccountError(
      503,
      'storage_unconfigured',
      'Token encryption is not configured on this server',
    );
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('TOKEN_ENCRYPTION_KEY must be 32 random bytes, base64-encoded');
  }
  return key;
}

export function isTokenEncryptionConfigured(): boolean {
  return Boolean(process.env.TOKEN_ENCRYPTION_KEY?.trim());
}

/** AES-256-GCM with the Cognito user ID as additional authenticated data. */
export function sealUserPayload(userId: string, value: unknown): string {
  const key = requireKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(userId, 'utf8'));
  const plain = Buffer.from(JSON.stringify({ v: VERSION, value }), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

export function openUserPayload<T>(userId: string, sealed: string): T {
  const key = requireKey();
  const data = Buffer.from(sealed, 'base64');
  if (data.length < 29) throw new AccountError(500, 'invalid_request', 'Stored secret is corrupt');
  const iv = data.subarray(0, 12);
  const tag = data.subarray(12, 28);
  const ciphertext = data.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(userId, 'utf8'));
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  const parsed = JSON.parse(plain) as { v?: number; value?: T };
  if (parsed.v !== VERSION || parsed.value === undefined) {
    throw new AccountError(500, 'invalid_request', 'Stored secret is corrupt');
  }
  return parsed.value;
}