import {
  normalizePasskeyIdentifier,
  resolvePasskeyUsername,
  usernameFromUserHandle,
} from '@/src/auth/passkeyUsername';

function utf8(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer;
}

describe('passkey username resolution', () => {
  test('accepts a normalized email or a Cognito username', () => {
    expect(normalizePasskeyIdentifier('  User@Example.COM ')).toBe('user@example.com');
    expect(normalizePasskeyIdentifier('54a844a8-40b1-70c7-ead4-618fd22124c2')).toBe(
      '54a844a8-40b1-70c7-ead4-618fd22124c2'
    );
    expect(normalizePasskeyIdentifier('bad user')).toBeNull();
    expect(normalizePasskeyIdentifier('user@')).toBeNull();
  });

  test('decodes userHandle as UTF-8 username or email', () => {
    expect(usernameFromUserHandle(utf8('54a844a8-40b1-70c7-ead4-618fd22124c2'))).toBe(
      '54a844a8-40b1-70c7-ead4-618fd22124c2'
    );
    expect(usernameFromUserHandle(utf8('User@Example.COM'))).toBe('user@example.com');
    expect(usernameFromUserHandle(null)).toBeNull();
    expect(usernameFromUserHandle(new ArrayBuffer(0))).toBeNull();
    expect(usernameFromUserHandle(Uint8Array.from([0xff, 0xfe]).buffer)).toBeNull();
  });

  test('prefers a typed email, then a remembered email, then the probe', async () => {
    const probe = jest.fn(async () => '54a844a8-40b1-70c7-ead4-618fd22124c2');
    await expect(
      resolvePasskeyUsername({
        typedEmail: 'Typed@Example.COM',
        rememberedEmail: 'remembered@example.com',
        probe,
      })
    ).resolves.toEqual({ source: 'typed-email', username: 'typed@example.com' });
    expect(probe).not.toHaveBeenCalled();

    await expect(
      resolvePasskeyUsername({
        typedEmail: '',
        rememberedEmail: 'Remembered@Example.COM',
        probe,
      })
    ).resolves.toEqual({ source: 'remembered-email', username: 'remembered@example.com' });
    expect(probe).not.toHaveBeenCalled();

    await expect(
      resolvePasskeyUsername({
        typedEmail: 'not-an-email',
        rememberedEmail: null,
        probe,
      })
    ).resolves.toEqual({
      source: 'probe',
      username: '54a844a8-40b1-70c7-ead4-618fd22124c2',
    });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  test('does not treat a stale remembered value as a probe fallback after Cognito starts', async () => {
    const probe = jest.fn(async () => 'other-user');
    await expect(
      resolvePasskeyUsername({
        typedEmail: '',
        rememberedEmail: 'stale@example.com',
        probe,
      })
    ).resolves.toEqual({ source: 'remembered-email', username: 'stale@example.com' });
    expect(probe).not.toHaveBeenCalled();
  });

  test('rejects a probe identifier that is not an email or Cognito username', async () => {
    await expect(
      resolvePasskeyUsername({
        typedEmail: '',
        rememberedEmail: null,
        probe: async () => 'bad user',
      })
    ).rejects.toThrow('No passkey account was found. Sign in with email instead.');
  });
});
