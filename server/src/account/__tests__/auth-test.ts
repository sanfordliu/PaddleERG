import { FetchError } from 'aws-jwt-verify/error';
import { getAccessTokenVerifier, verifyUserId } from '../auth';
import { configureCognito, token, trustTestKeys } from './fixtures';

const prev = { ...process.env };
beforeEach(() => {
  configureCognito();
  trustTestKeys();
});
afterEach(() => {
  process.env = { ...prev };
  jest.restoreAllMocks();
});

test('returns the user ID from a valid access token', async () => {
  await expect(verifyUserId(`Bearer ${token('user-a')}`)).resolves.toBe('user-a');
});

const past = Math.floor(Date.now() / 1000) - 60;
const otherPool = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Other';
test.each([
  ['no header', undefined],
  ['another scheme', `Basic ${token('user-a')}`],
  ['not a token', 'Bearer abc'],
  ['another signing key', `Bearer ${token('user-a', {}, { forged: true })}`],
  ['no signature', `Bearer ${token('user-a', {}, { alg: 'none' })}`],
  ['expired', `Bearer ${token('user-a', { exp: past })}`],
  ['an ID token', `Bearer ${token('user-a', { token_use: 'id' })}`],
  ['another app client', `Bearer ${token('user-a', { client_id: 'other' })}`],
  ['another user pool', `Bearer ${token('user-a', { iss: otherPool })}`],
  ['no user ID', `Bearer ${token('')}`],
])('rejects %s', async (_name, header) => {
  await expect(verifyUserId(header)).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
});

test('changing the payload breaks the signature', async () => {
  const [header, , signature] = token('user-a').split('.');
  const [, payload] = token('user-b').split('.');
  await expect(verifyUserId(`Bearer ${header}.${payload}.${signature}`)).rejects.toMatchObject({
    status: 401,
  });
});

test('failing to fetch the public keys does not look like a bad sign-in', async () => {
  jest
    .spyOn(getAccessTokenVerifier(), 'verify')
    .mockRejectedValue(new FetchError('https://example.test', 'offline'));
  await expect(verifyUserId(`Bearer ${token('user-a')}`)).rejects.toMatchObject({
    status: 503,
    code: 'auth_unavailable',
  });
});
