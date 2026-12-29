import {
  createPasskey,
  credentialToJson,
  getPasskey,
  isWebAuthnAvailable,
  MISSING_PASSKEY_REQUEST_OPTIONS,
  NO_PASSKEY_ON_ACCOUNT,
  passkeyOptionsFromSignInResult,
  passkeyRequestFromChallenge,
  toCreationOptions,
  toRequestOptions,
} from '@/src/auth/webauthn';

function bytes(text: string): ArrayBuffer {
  return Uint8Array.from(text, (c) => c.charCodeAt(0)).buffer;
}

describe('webauthn helpers', () => {
  test('decodes Cognito creation and request options', () => {
    const challenge = btoa('challenge').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    const userId = btoa('user').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    const created = toCreationOptions({
      challenge,
      user: { id: userId, name: 'a@b.c', displayName: 'a@b.c' },
      rp: { id: 'localhost', name: 'paddleerg' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    });
    expect(created.challenge).toBeInstanceOf(ArrayBuffer);
    expect(created.user.id).toBeInstanceOf(ArrayBuffer);

    const requested = toRequestOptions(
      JSON.stringify({ challenge, allowCredentials: [{ type: 'public-key', id: userId }] })
    );
    expect(requested.challenge).toBeInstanceOf(ArrayBuffer);
    expect(requested.allowCredentials?.[0]?.id).toBeInstanceOf(ArrayBuffer);
  });

  test('serializes assertion credentials for Cognito', () => {
    const credential = {
      id: 'cred',
      rawId: bytes('cred'),
      type: 'public-key',
      getClientExtensionResults: () => ({}),
      response: {
        clientDataJSON: bytes('client'),
        authenticatorData: bytes('auth'),
        signature: bytes('sig'),
        userHandle: bytes('user'),
      },
    } as unknown as PublicKeyCredential;
    const json = credentialToJson(credential);
    expect(json.id).toBe('cred');
    expect((json.response as { signature: string }).signature).toBeTruthy();
  });

  test('reads Cognito challenge parameters', () => {
    expect(
      passkeyRequestFromChallenge({ CREDENTIAL_REQUEST_OPTIONS: '{"challenge":"abc"}' })
    ).toBe('{"challenge":"abc"}');
    expect(() => passkeyRequestFromChallenge({})).toThrow(MISSING_PASSKEY_REQUEST_OPTIONS);
  });

  test('explains when Cognito offers no passkey for the account', () => {
    expect(() =>
      passkeyOptionsFromSignInResult({
        challengeName: 'SELECT_CHALLENGE',
        challengeParameters: {},
        availableChallenges: ['PASSWORD_SRP', 'PASSWORD', 'EMAIL_OTP'],
      })
    ).toThrow(NO_PASSKEY_ON_ACCOUNT);
    expect(() =>
      passkeyOptionsFromSignInResult({
        challengeName: 'SELECT_CHALLENGE',
        challengeParameters: {},
      })
    ).toThrow(NO_PASSKEY_ON_ACCOUNT);
  });

  test('keeps a missing-options error when WEB_AUTHN was expected', () => {
    expect(
      passkeyOptionsFromSignInResult({
        challengeName: 'WEB_AUTHN',
        challengeParameters: { CREDENTIAL_REQUEST_OPTIONS: '{"challenge":"abc"}' },
      })
    ).toBe('{"challenge":"abc"}');
    expect(() =>
      passkeyOptionsFromSignInResult({
        challengeName: 'WEB_AUTHN',
        challengeParameters: {},
      })
    ).toThrow(MISSING_PASSKEY_REQUEST_OPTIONS);
    expect(() =>
      passkeyOptionsFromSignInResult({
        challengeName: 'SELECT_CHALLENGE',
        challengeParameters: {},
        availableChallenges: ['WEB_AUTHN', 'PASSWORD'],
      })
    ).toThrow(MISSING_PASSKEY_REQUEST_OPTIONS);
    expect(
      passkeyOptionsFromSignInResult({
        challengeName: 'SELECT_CHALLENGE',
        challengeParameters: { CREDENTIAL_REQUEST_OPTIONS: '{"challenge":"abc"}' },
        availableChallenges: ['WEB_AUTHN', 'PASSWORD'],
      })
    ).toBe('{"challenge":"abc"}');
  });

  test('creates and reads a passkey when WebAuthn is present', async () => {
    const credential = {
      id: 'cred',
      rawId: bytes('cred'),
      type: 'public-key',
      getClientExtensionResults: () => ({}),
      response: {
        clientDataJSON: bytes('client'),
        attestationObject: bytes('attest'),
        getTransports: () => ['internal'],
      },
    };
    Object.assign(globalThis, {
      PublicKeyCredential: function PublicKeyCredential() {},
      navigator: {
        credentials: {
          create: async () => credential,
          get: async () => ({
            ...credential,
            response: {
              clientDataJSON: bytes('client'),
              authenticatorData: bytes('auth'),
              signature: bytes('sig'),
              userHandle: null,
            },
          }),
        },
      },
    });
    expect(isWebAuthnAvailable()).toBe(true);
    await expect(createPasskey({ challenge: 'YQ', user: { id: 'Yg', name: 'a', displayName: 'a' }, rp: { name: 'p' }, pubKeyCredParams: [] })).resolves.toMatchObject({
      id: 'cred',
    });
    await expect(getPasskey({ challenge: 'YQ' })).resolves.toMatchObject({ id: 'cred' });
  });
});
