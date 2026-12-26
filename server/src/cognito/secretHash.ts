import { createHmac } from 'crypto';

/** Cognito SECRET_HASH: Base64(HMAC_SHA256(clientSecret, username + clientId)). */
export function secretHash(username: string, clientId: string, clientSecret: string): string {
  return createHmac('sha256', clientSecret).update(username + clientId).digest('base64');
}
