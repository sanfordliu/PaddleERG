function trimEnv(name: string): string {
  return process.env[name]?.trim() ?? '';
}

export interface CognitoConfig {
  region: string;
  userPoolId: string;
  clientId: string;
  clientSecret: string;
  domain: string;
  redirectUri: string;
  clientReturnUrl: string;
  googleEnabled: boolean;
  appleEnabled: boolean;
}

export function isCognitoConfigured(): boolean {
  return Boolean(
    trimEnv('COGNITO_REGION') &&
      trimEnv('COGNITO_USER_POOL_ID') &&
      trimEnv('COGNITO_CLIENT_ID') &&
      trimEnv('COGNITO_CLIENT_SECRET') &&
      trimEnv('COGNITO_DOMAIN')
  );
}

export function getCognitoConfig(): CognitoConfig {
  const region = trimEnv('COGNITO_REGION');
  const userPoolId = trimEnv('COGNITO_USER_POOL_ID');
  const clientId = trimEnv('COGNITO_CLIENT_ID');
  const clientSecret = trimEnv('COGNITO_CLIENT_SECRET');
  const domain = trimEnv('COGNITO_DOMAIN').replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (!region || !userPoolId || !clientId || !clientSecret || !domain) {
    throw new Error(
      'Cognito is not configured. Set COGNITO_REGION, COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID, COGNITO_CLIENT_SECRET, and COGNITO_DOMAIN.'
    );
  }
  return {
    region,
    userPoolId,
    clientId,
    clientSecret,
    domain,
    redirectUri:
      trimEnv('COGNITO_REDIRECT_URI') || 'http://localhost:8788/auth/callback',
    clientReturnUrl: trimEnv('CLIENT_RETURN_URL') || 'http://localhost:8081',
    googleEnabled: trimEnv('COGNITO_GOOGLE_ENABLED') === 'true',
    appleEnabled: trimEnv('COGNITO_APPLE_ENABLED') === 'true',
  };
}

export function cognitoHostedBase(config: CognitoConfig = getCognitoConfig()): string {
  return `https://${config.domain}`;
}

export function cognitoIdpEndpoint(config: CognitoConfig = getCognitoConfig()): string {
  return `https://cognito-idp.${config.region}.amazonaws.com/`;
}
