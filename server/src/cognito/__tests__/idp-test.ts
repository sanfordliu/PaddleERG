import {
  CognitoError,
  completePasskeySignIn,
  completeWebAuthnRegistration,
  confirmEmailOtp,
  confirmForgotPassword,
  confirmSignUp,
  deleteWebAuthnCredential,
  forgotPassword,
  globalSignOut,
  listWebAuthnCredentials,
  refreshTokens,
  resendConfirmation,
  signInWithPassword,
  signUp,
  startEmailOtp,
  startPasskeySignIn,
  startWebAuthnRegistration,
} from '../idp';

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('cognito idp client', () => {
  const prev = { ...process.env };
  const fetchMock = jest.fn();

  beforeEach(() => {
    process.env.COGNITO_REGION = 'us-east-1';
    process.env.COGNITO_USER_POOL_ID = 'pool';
    process.env.COGNITO_CLIENT_ID = 'cid';
    process.env.COGNITO_CLIENT_SECRET = 'csecret';
    process.env.COGNITO_DOMAIN = 'paddleerg.auth.us-east-1.amazoncognito.com';
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    process.env = { ...prev };
    fetchMock.mockReset();
  });

  test('signUp posts SecretHash and email', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ UserConfirmed: false }));
    await expect(signUp('a@b.c', 'Abcdefg1')).resolves.toEqual({ userConfirmed: false });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.Username).toBe('a@b.c');
    expect(body.SecretHash).toBeTruthy();
  });

  test('password sign-in maps tokens', async () => {
    const idToken = `h.${Buffer.from(JSON.stringify({ email: 'a@b.c', sub: 's', 'cognito:username': 'a@b.c' })).toString('base64url')}.s`;
    fetchMock.mockResolvedValue(
      jsonResponse({
        AuthenticationResult: {
          AccessToken: 'access',
          IdToken: idToken,
          RefreshToken: 'refresh',
          ExpiresIn: 60,
        },
      })
    );
    const outcome = await signInWithPassword('a@b.c', 'Abcdefg1');
    expect(outcome.kind).toBe('tokens');
    if (outcome.kind === 'tokens') {
      expect(outcome.tokens.email).toBe('a@b.c');
      expect(outcome.tokens.username).toBe('a@b.c');
      expect(outcome.tokens.accessToken).toBe('access');
    }
  });

  test('password sign-in stores sub when the ID token has no Cognito username', async () => {
    const idToken = `h.${Buffer.from(JSON.stringify({ email: 'a@b.c', sub: 'uuid-1' })).toString('base64url')}.s`;
    fetchMock.mockResolvedValue(
      jsonResponse({
        AuthenticationResult: {
          AccessToken: 'access',
          IdToken: idToken,
          RefreshToken: 'refresh',
          ExpiresIn: 60,
        },
      })
    );
    const outcome = await signInWithPassword('a@b.c', 'Abcdefg1');
    expect(outcome.kind).toBe('tokens');
    if (outcome.kind === 'tokens') {
      expect(outcome.tokens.username).toBe('uuid-1');
      expect(outcome.tokens.email).toBe('a@b.c');
    }
  });

  test('email OTP returns a challenge', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ChallengeName: 'EMAIL_OTP',
        Session: 'sess',
        ChallengeParameters: { CODE_DELIVERY_DESTINATION: 'a***@b.c' },
      })
    );
    const outcome = await startEmailOtp('a@b.c');
    expect(outcome).toMatchObject({
      kind: 'challenge',
      challenge: { challengeName: 'EMAIL_OTP', session: 'sess' },
    });
  });

  test('confirm email OTP maps tokens', async () => {
    const idToken = `h.${Buffer.from(JSON.stringify({ email: 'a@b.c' })).toString('base64url')}.s`;
    fetchMock.mockResolvedValue(
      jsonResponse({
        AuthenticationResult: { AccessToken: 'a', IdToken: idToken, RefreshToken: 'r', ExpiresIn: 10 },
      })
    );
    const outcome = await confirmEmailOtp('a@b.c', 'sess', '123456');
    expect(outcome.kind).toBe('tokens');
  });

  test('passkey start and complete', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ChallengeName: 'WEB_AUTHN',
        Session: 'sess',
        ChallengeParameters: { CREDENTIAL_REQUEST_OPTIONS: '{"challenge":"abc"}' },
      })
    );
    const start = await startPasskeySignIn('a@b.c');
    expect(start.kind).toBe('challenge');
    const startBody = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(startBody.AuthParameters.USERNAME).toBe('a@b.c');
    expect(startBody.AuthParameters.SECRET_HASH).toBe(
      (await import('../secretHash')).secretHash('a@b.c', 'cid', 'csecret')
    );

    const idToken = `h.${Buffer.from(JSON.stringify({ email: 'a@b.c' })).toString('base64url')}.s`;
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        AuthenticationResult: { AccessToken: 'a', IdToken: idToken, ExpiresIn: 10 },
      })
    );
    const done = await completePasskeySignIn('a@b.c', 'sess', { id: 'cred' });
    expect(done.kind).toBe('tokens');
  });

  test('passkey SECRET_HASH uses the submitted username, including a Cognito UUID', async () => {
    const { secretHash } = await import('../secretHash');
    const uuid = '54a844a8-40b1-70c7-ead4-618fd22124c2';
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ChallengeName: 'WEB_AUTHN',
        Session: 'sess',
        ChallengeParameters: { CREDENTIAL_REQUEST_OPTIONS: '{"challenge":"abc"}' },
      })
    );
    await startPasskeySignIn(uuid);
    const startBody = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(startBody.AuthParameters.USERNAME).toBe(uuid);
    expect(startBody.AuthParameters.SECRET_HASH).toBe(secretHash(uuid, 'cid', 'csecret'));
    expect(startBody.AuthParameters.SECRET_HASH).not.toBe(secretHash('a@b.c', 'cid', 'csecret'));

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        AuthenticationResult: {
          AccessToken: 'a',
          IdToken: `h.${Buffer.from(JSON.stringify({ email: 'a@b.c' })).toString('base64url')}.s`,
          ExpiresIn: 10,
        },
      })
    );
    await completePasskeySignIn(uuid, 'sess', { id: 'cred' });
    const completeBody = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(completeBody.ChallengeResponses.USERNAME).toBe(uuid);
    expect(completeBody.ChallengeResponses.SECRET_HASH).toBe(secretHash(uuid, 'cid', 'csecret'));
  });

  test('maps Cognito API errors', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ __type: 'NotAuthorizedException', message: 'Incorrect username or password.' }, 400)
    );
    await expect(signInWithPassword('a@b.c', 'bad')).rejects.toMatchObject({
      code: 'NotAuthorizedException',
    });
  });

  test('refresh keeps previous refresh token when omitted', async () => {
    const idToken = `h.${Buffer.from(JSON.stringify({ email: 'a@b.c', sub: 's' })).toString('base64url')}.s`;
    fetchMock.mockResolvedValue(
      jsonResponse({
        AuthenticationResult: { AccessToken: 'a2', IdToken: idToken, ExpiresIn: 10 },
      })
    );
    const tokens = await refreshTokens('old-refresh', 'a@b.c');
    expect(tokens.refreshToken).toBe('old-refresh');
  });

  test('refresh SECRET_HASH uses the Cognito username, not the email alias', async () => {
    const { secretHash } = await import('../secretHash');
    const uuid = '34e81438-c061-708b-b79e-f51c55f0da59';
    const idToken = `h.${Buffer.from(JSON.stringify({ email: 'a@b.c', sub: uuid, 'cognito:username': uuid })).toString('base64url')}.s`;
    fetchMock.mockResolvedValue(
      jsonResponse({
        AuthenticationResult: { AccessToken: 'a2', IdToken: idToken, RefreshToken: 'r2', ExpiresIn: 10 },
      })
    );
    await refreshTokens('old-refresh', uuid);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.AuthFlow).toBe('REFRESH_TOKEN_AUTH');
    expect(body.AuthParameters.SECRET_HASH).toBe(secretHash(uuid, 'cid', 'csecret'));
    expect(body.AuthParameters.SECRET_HASH).not.toBe(secretHash('a@b.c', 'cid', 'csecret'));
  });

  test('startWebAuthnRegistration requires options', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ CredentialCreationOptions: { challenge: 'x' } }));
    await expect(startWebAuthnRegistration('access')).resolves.toEqual({ challenge: 'x' });
  });

  test('confirm, resend, forgot, register, and sign-out call Cognito', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));
    await confirmSignUp('a@b.c', '123456');
    await resendConfirmation('a@b.c');
    await forgotPassword('a@b.c');
    await confirmForgotPassword('a@b.c', '123456', 'Abcdefg1');
    await completeWebAuthnRegistration('access', { id: 'cred' });
    await globalSignOut('access');
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  test('lists and deletes passkeys with the user access token', async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          Credentials: [
            {
              CredentialId: 'cred-1',
              FriendlyCredentialName: 'Roaming passkey',
              CreatedAt: 1736293876.115,
              AuthenticatorAttachment: 'cross-platform',
            },
          ],
          NextToken: 'page-2',
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          Credentials: [{ CredentialId: 'cred-2', FriendlyCredentialName: 'Phone' }],
        })
      )
      .mockResolvedValueOnce(jsonResponse({}));

    await expect(listWebAuthnCredentials('access')).resolves.toEqual([
      {
        credentialId: 'cred-1',
        friendlyName: 'Roaming passkey',
        createdAt: 1736293876.115,
        authenticatorAttachment: 'cross-platform',
      },
      {
        credentialId: 'cred-2',
        friendlyName: 'Phone',
        createdAt: null,
        authenticatorAttachment: null,
      },
    ]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
      AccessToken: 'access',
      MaxResults: 20,
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({
      AccessToken: 'access',
      MaxResults: 20,
      NextToken: 'page-2',
    });

    await deleteWebAuthnCredential('access', 'cred-1');
    expect(JSON.parse(fetchMock.mock.calls[2][1].body as string)).toEqual({
      AccessToken: 'access',
      CredentialId: 'cred-1',
    });
  });

  test('maps Cognito failures without a type, Message text, or token fields', async () => {
    expect(new CognitoError('plain')).toMatchObject({ status: 400, code: 'CognitoError' });

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => {
        throw new Error('not json');
      },
    });
    await expect(signInWithPassword('a@b.c', 'bad')).rejects.toMatchObject({
      status: 502,
      code: 'CognitoError',
      message: 'Cognito InitiateAuth failed',
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({ Message: 'Nope' }, 400));
    await expect(signInWithPassword('a@b.c', 'bad')).rejects.toMatchObject({
      status: 400,
      message: 'Nope',
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({ AuthenticationResult: { AccessToken: 'a' } }));
    await expect(signInWithPassword('a@b.c', 'Abcdefg1')).rejects.toMatchObject({
      code: 'InvalidTokenResponse',
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await expect(signInWithPassword('a@b.c', 'Abcdefg1')).rejects.toMatchObject({
      code: 'UnexpectedAuthResponse',
    });

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ ChallengeName: 'EMAIL_OTP', Session: 'sess' })
    );
    await expect(startEmailOtp('a@b.c')).resolves.toMatchObject({
      kind: 'challenge',
      challenge: { challengeParameters: {} },
    });

    const idToken = `h.${Buffer.from(JSON.stringify({ email: 'a@b.c', sub: 's' })).toString('base64url')}.s`;
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ AuthenticationResult: { AccessToken: 'a', IdToken: idToken } })
    );
    const outcome = await signInWithPassword('a@b.c', 'Abcdefg1');
    expect(outcome.kind).toBe('tokens');
    if (outcome.kind === 'tokens') expect(outcome.tokens.refreshToken).toBe('');

    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await expect(refreshTokens('r', 'a@b.c')).rejects.toMatchObject({ code: 'InvalidTokenResponse' });

    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await expect(startWebAuthnRegistration('access')).rejects.toMatchObject({
      code: 'InvalidPasskeyOptions',
    });

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        Credentials: [{ FriendlyCredentialName: '  ' }, { CredentialId: '  ok  ', FriendlyCredentialName: '  ' }],
      })
    );
    await expect(listWebAuthnCredentials('access')).resolves.toEqual([
      {
        credentialId: 'ok',
        friendlyName: null,
        createdAt: null,
        authenticatorAttachment: null,
      },
    ]);
  });
});

