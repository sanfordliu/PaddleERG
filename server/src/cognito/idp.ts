import { cognitoIdpEndpoint, getCognitoConfig } from './config';
import { secretHash } from './secretHash';
import { claimsFromIdToken } from './jwt';

export class CognitoError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status = 400, code = 'CognitoError') {
    super(message);
    this.name = 'CognitoError';
    this.status = status;
    this.code = code;
  }
}

export interface AuthTokens {
  accessToken: string;
  idToken: string;
  refreshToken: string;
  expiresAt: number;
  email?: string;
  username?: string;
  sub?: string;
}

export interface ChallengeResult {
  challengeName: string;
  session: string;
  challengeParameters: Record<string, string>;
  availableChallenges?: string[];
}

export type AuthOutcome =
  | { kind: 'tokens'; tokens: AuthTokens }
  | { kind: 'challenge'; challenge: ChallengeResult };

interface CognitoApiErrorBody {
  __type?: string;
  message?: string;
  Message?: string;
}

async function cognitoCall<T>(target: string, body: Record<string, unknown>): Promise<T> {
  const config = getCognitoConfig();
  const response = await fetch(cognitoIdpEndpoint(config), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': `AWSCognitoIdentityProviderService.${target}`,
    },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & CognitoApiErrorBody;
  if (!response.ok) {
    const code = (data.__type ?? 'CognitoError').split('#').pop() ?? 'CognitoError';
    const message = data.message ?? data.Message ?? `Cognito ${target} failed`;
    throw new CognitoError(message, response.status >= 500 ? 502 : 400, code);
  }
  return data;
}

function hashFor(username: string): string {
  const { clientId, clientSecret } = getCognitoConfig();
  return secretHash(username, clientId, clientSecret);
}

function tokensFromResult(result: {
  AccessToken?: string;
  IdToken?: string;
  RefreshToken?: string;
  ExpiresIn?: number;
}): AuthTokens {
  if (!result.AccessToken || !result.IdToken) {
    throw new CognitoError('Cognito token response missing fields', 502, 'InvalidTokenResponse');
  }
  const claims = claimsFromIdToken(result.IdToken);
  return {
    accessToken: result.AccessToken,
    idToken: result.IdToken,
    refreshToken: result.RefreshToken ?? '',
    expiresAt: Math.floor(Date.now() / 1000) + (result.ExpiresIn ?? 3600),
    email: claims.email,
    username: claims.username ?? claims.sub,
    sub: claims.sub,
  };
}

function outcomeFromAuth(data: {
  AuthenticationResult?: {
    AccessToken?: string;
    IdToken?: string;
    RefreshToken?: string;
    ExpiresIn?: number;
  };
  ChallengeName?: string;
  Session?: string;
  ChallengeParameters?: Record<string, string>;
  AvailableChallenges?: string[];
}): AuthOutcome {
  if (data.AuthenticationResult) {
    return { kind: 'tokens', tokens: tokensFromResult(data.AuthenticationResult) };
  }
  if (data.ChallengeName && data.Session) {
    return {
      kind: 'challenge',
      challenge: {
        challengeName: data.ChallengeName,
        session: data.Session,
        challengeParameters: data.ChallengeParameters ?? {},
        availableChallenges: data.AvailableChallenges,
      },
    };
  }
  throw new CognitoError('Unexpected Cognito authentication response', 502, 'UnexpectedAuthResponse');
}

export async function signUp(email: string, password: string): Promise<{ userConfirmed: boolean }> {
  const { clientId } = getCognitoConfig();
  const data = await cognitoCall<{ UserConfirmed?: boolean }>('SignUp', {
    ClientId: clientId,
    SecretHash: hashFor(email),
    Username: email,
    Password: password,
    UserAttributes: [{ Name: 'email', Value: email }],
  });
  return { userConfirmed: Boolean(data.UserConfirmed) };
}

export async function confirmSignUp(email: string, code: string): Promise<void> {
  const { clientId } = getCognitoConfig();
  await cognitoCall('ConfirmSignUp', {
    ClientId: clientId,
    SecretHash: hashFor(email),
    Username: email,
    ConfirmationCode: code,
  });
}

export async function resendConfirmation(email: string): Promise<void> {
  const { clientId } = getCognitoConfig();
  await cognitoCall('ResendConfirmationCode', {
    ClientId: clientId,
    SecretHash: hashFor(email),
    Username: email,
  });
}

export async function signInWithPassword(email: string, password: string): Promise<AuthOutcome> {
  const { clientId } = getCognitoConfig();
  const data = await cognitoCall<Parameters<typeof outcomeFromAuth>[0]>('InitiateAuth', {
    AuthFlow: 'USER_AUTH',
    ClientId: clientId,
    AuthParameters: {
      USERNAME: email,
      PREFERRED_CHALLENGE: 'PASSWORD',
      PASSWORD: password,
      SECRET_HASH: hashFor(email),
    },
  });
  return outcomeFromAuth(data);
}

export async function startEmailOtp(email: string): Promise<AuthOutcome> {
  const { clientId } = getCognitoConfig();
  const data = await cognitoCall<Parameters<typeof outcomeFromAuth>[0]>('InitiateAuth', {
    AuthFlow: 'USER_AUTH',
    ClientId: clientId,
    AuthParameters: {
      USERNAME: email,
      PREFERRED_CHALLENGE: 'EMAIL_OTP',
      SECRET_HASH: hashFor(email),
    },
  });
  return outcomeFromAuth(data);
}

export async function confirmEmailOtp(
  email: string,
  session: string,
  code: string
): Promise<AuthOutcome> {
  const { clientId } = getCognitoConfig();
  const data = await cognitoCall<Parameters<typeof outcomeFromAuth>[0]>('RespondToAuthChallenge', {
    ClientId: clientId,
    ChallengeName: 'EMAIL_OTP',
    Session: session,
    ChallengeResponses: {
      USERNAME: email,
      EMAIL_OTP_CODE: code,
      SECRET_HASH: hashFor(email),
    },
  });
  return outcomeFromAuth(data);
}

export async function startPasskeySignIn(username: string): Promise<AuthOutcome> {
  const { clientId } = getCognitoConfig();
  const data = await cognitoCall<Parameters<typeof outcomeFromAuth>[0]>('InitiateAuth', {
    AuthFlow: 'USER_AUTH',
    ClientId: clientId,
    AuthParameters: {
      USERNAME: username,
      PREFERRED_CHALLENGE: 'WEB_AUTHN',
      SECRET_HASH: hashFor(username),
    },
  });
  return outcomeFromAuth(data);
}

export async function completePasskeySignIn(
  username: string,
  session: string,
  credential: unknown
): Promise<AuthOutcome> {
  const { clientId } = getCognitoConfig();
  const data = await cognitoCall<Parameters<typeof outcomeFromAuth>[0]>('RespondToAuthChallenge', {
    ClientId: clientId,
    ChallengeName: 'WEB_AUTHN',
    Session: session,
    ChallengeResponses: {
      USERNAME: username,
      CREDENTIAL: JSON.stringify(credential),
      SECRET_HASH: hashFor(username),
    },
  });
  return outcomeFromAuth(data);
}

export async function refreshTokens(refreshToken: string, username: string): Promise<AuthTokens> {
  const { clientId } = getCognitoConfig();
  const data = await cognitoCall<{
    AuthenticationResult?: {
      AccessToken?: string;
      IdToken?: string;
      RefreshToken?: string;
      ExpiresIn?: number;
    };
  }>('InitiateAuth', {
    AuthFlow: 'REFRESH_TOKEN_AUTH',
    ClientId: clientId,
    AuthParameters: {
      REFRESH_TOKEN: refreshToken,
      SECRET_HASH: hashFor(username),
    },
  });
  if (!data.AuthenticationResult) {
    throw new CognitoError('Refresh did not return tokens', 502, 'InvalidTokenResponse');
  }
  const tokens = tokensFromResult({
    ...data.AuthenticationResult,
    RefreshToken: data.AuthenticationResult.RefreshToken ?? refreshToken,
  });
  return tokens;
}

export async function forgotPassword(email: string): Promise<void> {
  const { clientId } = getCognitoConfig();
  await cognitoCall('ForgotPassword', {
    ClientId: clientId,
    SecretHash: hashFor(email),
    Username: email,
  });
}

export async function confirmForgotPassword(
  email: string,
  code: string,
  password: string
): Promise<void> {
  const { clientId } = getCognitoConfig();
  await cognitoCall('ConfirmForgotPassword', {
    ClientId: clientId,
    SecretHash: hashFor(email),
    Username: email,
    ConfirmationCode: code,
    Password: password,
  });
}

export async function startWebAuthnRegistration(accessToken: string): Promise<unknown> {
  const data = await cognitoCall<{ CredentialCreationOptions?: unknown }>(
    'StartWebAuthnRegistration',
    { AccessToken: accessToken }
  );
  if (!data.CredentialCreationOptions) {
    throw new CognitoError('Missing passkey registration options', 502, 'InvalidPasskeyOptions');
  }
  return data.CredentialCreationOptions;
}

export async function completeWebAuthnRegistration(
  accessToken: string,
  credential: unknown
): Promise<void> {
  await cognitoCall('CompleteWebAuthnRegistration', {
    AccessToken: accessToken,
    Credential: credential,
  });
}

export interface PasskeyCredential {
  credentialId: string;
  friendlyName: string | null;
  createdAt: number | null;
  authenticatorAttachment: string | null;
}

interface CognitoWebAuthnCredential {
  CredentialId?: string;
  FriendlyCredentialName?: string;
  CreatedAt?: number;
  AuthenticatorAttachment?: string;
}

function passkeyFromCognito(item: CognitoWebAuthnCredential): PasskeyCredential | null {
  const credentialId = item.CredentialId?.trim();
  if (!credentialId) return null;
  return {
    credentialId,
    friendlyName: item.FriendlyCredentialName?.trim() || null,
    createdAt: typeof item.CreatedAt === 'number' ? item.CreatedAt : null,
    authenticatorAttachment: item.AuthenticatorAttachment?.trim() || null,
  };
}

/** Lists the signed-in user's passkeys. Cognito authorizes this with the user's access token. */
export async function listWebAuthnCredentials(accessToken: string): Promise<PasskeyCredential[]> {
  const credentials: PasskeyCredential[] = [];
  let nextToken: string | undefined;
  do {
    const data = await cognitoCall<{
      Credentials?: CognitoWebAuthnCredential[];
      NextToken?: string;
    }>('ListWebAuthnCredentials', {
      AccessToken: accessToken,
      MaxResults: 20,
      ...(nextToken ? { NextToken: nextToken } : {}),
    });
    for (const item of data.Credentials ?? []) {
      const passkey = passkeyFromCognito(item);
      if (passkey) credentials.push(passkey);
    }
    nextToken = data.NextToken;
  } while (nextToken);
  return credentials;
}

/** Deletes one of the signed-in user's passkeys. Cognito authorizes this with the user's access token. */
export async function deleteWebAuthnCredential(
  accessToken: string,
  credentialId: string
): Promise<void> {
  await cognitoCall('DeleteWebAuthnCredential', {
    AccessToken: accessToken,
    CredentialId: credentialId,
  });
}

export async function globalSignOut(accessToken: string): Promise<void> {
  await cognitoCall('GlobalSignOut', { AccessToken: accessToken });
}
