import {
  credentialToJson,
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
    expect(() => passkeyRequestFromChallenge({})).toThrow(/passkey request options/);
  });
});
