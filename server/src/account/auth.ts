import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { FetchError, WaitPeriodNotYetEndedJwkError } from 'aws-jwt-verify/error';
import type { NextFunction, Request, Response } from 'express';
import { getCognitoConfig } from '../cognito/config';
import { AccountError } from './errors';

function createVerifier(userPoolId: string, clientId: string) {
  return CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: 'access' });
}

let cached: { key: string; verifier: ReturnType<typeof createVerifier> } | null = null;

/** Kept between requests because it caches the user pool's public keys. */
export function getAccessTokenVerifier() {
  const { userPoolId, clientId } = getCognitoConfig();
  const key = `${userPoolId} ${clientId}`;
  if (cached?.key !== key) cached = { key, verifier: createVerifier(userPoolId, clientId) };
  return cached.verifier;
}

const unauthorized = () => new AccountError(401, 'unauthorized', 'Sign in again to continue');

/** Checks the signature, issuer, app client, expiry and type, then returns the Cognito user ID. */
export async function verifyAccessToken(accessToken: string): Promise<string> {
  try {
    const { sub } = await getAccessTokenVerifier().verify(accessToken);
    if (typeof sub !== 'string' || !sub) throw unauthorized();
    return sub;
  } catch (e) {
    // A 401 would sign the user out, so say when the keys could not be fetched instead.
    if (e instanceof FetchError || e instanceof WaitPeriodNotYetEndedJwkError) {
      throw new AccountError(503, 'auth_unavailable', 'Could not check your sign-in. Try again soon');
    }
    throw unauthorized();
  }
}

export async function verifyUserId(authorization: string | undefined): Promise<string> {
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(authorization ?? '')?.[1];
  if (!token) throw unauthorized();
  return verifyAccessToken(token);
}

/** Sets the only source of the user ID that account routes may use. */
export async function requireUser(req: Request, res: Response, next: NextFunction) {
  res.locals.userId = await resolveUserId(req);
  next();
}

/** Bearer header for native clients, or the browser's httpOnly session cookie. */
export async function resolveUserId(req: Request): Promise<string> {
  const header = req.get('authorization');
  const bearer = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(header ?? '')?.[1];
  if (bearer) return verifyAccessToken(bearer);
  const { accessTokenFromRequest } = await import('../auth/browserSession');
  const fromCookie = await accessTokenFromRequest(req);
  if (fromCookie) return verifyAccessToken(fromCookie);
  throw unauthorized();
}
