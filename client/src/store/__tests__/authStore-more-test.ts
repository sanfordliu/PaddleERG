const mockMemory = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockMemory.get(key) ?? null,
    setItem: async (key: string, value: string) => void mockMemory.set(key, value),
    removeItem: async (key: string) => void mockMemory.delete(key),
    getAllKeys: async () => [...mockMemory.keys()],
  },
}));
const mockStored = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockStored.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockStored.set(key, value),
  deleteItemAsync: async (key: string) => void mockStored.delete(key),
}));

const mockSignUp = jest.fn();
const mockConfirm = jest.fn();
const mockResend = jest.fn();
const mockStartOtp = jest.fn();
const mockConfirmOtp = jest.fn();
const mockForgot = jest.fn();
const mockReset = jest.fn();
const mockConfig = jest.fn();
const mockRedeem = jest.fn();
const mockClaim = jest.fn();
const mockFetchMe = jest.fn();
jest.mock('@/src/auth/api', () => ({
  ...jest.requireActual('@/src/auth/api'),
  signUp: (...args: unknown[]) => mockSignUp(...args),
  confirmSignUp: (...args: unknown[]) => mockConfirm(...args),
  resendConfirmation: (...args: unknown[]) => mockResend(...args),
  startEmailOtp: (...args: unknown[]) => mockStartOtp(...args),
  confirmEmailOtp: (...args: unknown[]) => mockConfirmOtp(...args),
  forgotPassword: (...args: unknown[]) => mockForgot(...args),
  confirmForgotPassword: (...args: unknown[]) => mockReset(...args),
  fetchAuthConfig: (...args: unknown[]) => mockConfig(...args),
  redeemAuthSession: (...args: unknown[]) => mockRedeem(...args),
  claimAuthSession: (...args: unknown[]) => mockClaim(...args),
  fetchAuthMe: (...args: unknown[]) => mockFetchMe(...args),
  signOutRemote: async () => {},
}));

import {
  currentUserId,
  ensureWebSessionFresh,
  isSignedIn,
  selectAuthEmail,
  selectAuthUserId,
  selectSignedIn,
  signedInEmail,
  useAuthStore,
} from '@/src/store/authStore';

const tokens = {
  accessToken: 'a',
  idToken: '',
  refreshToken: 'r',
  username: 'ann',
  sub: 'ann',
  email: 'a@b.c',
  expiresAt: Date.now() / 1000 + 3600,
};

beforeEach(() => {
  mockStored.clear();
  mockSignUp.mockReset();
  mockConfirm.mockReset();
  mockResend.mockReset();
  mockStartOtp.mockReset();
  mockConfirmOtp.mockReset();
  mockForgot.mockReset();
  mockReset.mockReset();
  mockConfig.mockReset();
  mockRedeem.mockReset();
  mockClaim.mockReset();
  mockFetchMe.mockReset();
  useAuthStore.setState({
    tokens: null,
    sessionUser: null,
    config: null,
    hydrated: false,
    tokensLoaded: false,
    status: null,
    error: null,
  });
});

test('account creation, confirmation, and password reset report status', async () => {
  mockSignUp.mockResolvedValueOnce({ status: 'confirm_required' });
  await expect(useAuthStore.getState().signUpWithEmail('a@b.c', 'Abcdefg1')).resolves.toBe(
    'confirm_required'
  );
  mockSignUp.mockResolvedValueOnce({ status: 'confirmed' });
  await expect(useAuthStore.getState().signUpWithEmail('a@b.c', 'Abcdefg1')).resolves.toBe('confirmed');
  mockSignUp.mockRejectedValueOnce(new Error('exists'));
  await expect(useAuthStore.getState().signUpWithEmail('a@b.c', 'Abcdefg1')).rejects.toThrow('exists');

  mockConfirm.mockResolvedValue(undefined);
  await useAuthStore.getState().confirmAccount('a@b.c', '1');
  mockResend.mockResolvedValue(undefined);
  await useAuthStore.getState().resendCode('a@b.c');
  mockForgot.mockResolvedValue(undefined);
  await useAuthStore.getState().requestPasswordReset('a@b.c');
  mockReset.mockResolvedValue(undefined);
  await useAuthStore.getState().resetPassword('a@b.c', '1', 'Abcdefg1');
  useAuthStore.getState().clearMessages();
  expect(useAuthStore.getState().status).toBeNull();
});

test('email code sign-in can finish immediately or ask for a code', async () => {
  mockStartOtp.mockResolvedValueOnce({ status: 'signed_in', tokens });
  await expect(useAuthStore.getState().requestEmailCode('a@b.c')).resolves.toBe('');
  expect(useAuthStore.getState().tokens?.sub).toBe('ann');

  useAuthStore.setState({ tokens: null });
  mockStartOtp.mockResolvedValueOnce({ status: 'challenge', session: 'sess', challengeName: 'EMAIL_OTP', challengeParameters: {} });
  await expect(useAuthStore.getState().requestEmailCode('a@b.c')).resolves.toBe('sess');
  mockConfirmOtp.mockResolvedValue({ status: 'signed_in', tokens });
  await useAuthStore.getState().confirmEmailCode('a@b.c', 'sess', '1');
  expect(currentUserId()).toBe('ann');
  expect(isSignedIn()).toBe(true);
  expect(signedInEmail()).toBe('a@b.c');
  expect(selectAuthUserId(useAuthStore.getState())).toBe('ann');
  expect(selectSignedIn(useAuthStore.getState())).toBe(true);
  expect(selectAuthEmail(useAuthStore.getState())).toBe('a@b.c');
});

test('native hydrate loads tokens and a social session', async () => {
  mockStored.set('paddleerg-auth-tokens', JSON.stringify(tokens));
  mockConfig.mockResolvedValue({ configured: true, methods: { email: true, google: false, apple: false, passkey: true } });
  await useAuthStore.getState().hydrate();
  expect(useAuthStore.getState().tokens?.accessToken).toBe('a');
  expect(await useAuthStore.getState().loadConfig()).toMatchObject({ configured: true });
  await expect(useAuthStore.getState().completeSocialSession('sid')).rejects.toThrow(/Start sign-in/);
  expect(useAuthStore.getState().beginSocial('Google')).toContain('/auth/authorize');
  mockRedeem.mockResolvedValue(tokens);
  await useAuthStore.getState().completeSocialSession('sid');
  expect(useAuthStore.getState().status).toBeNull();
  await ensureWebSessionFresh();
});

test('failed sign-in methods keep the error', async () => {
  mockStartOtp.mockResolvedValue({ status: 'nope' });
  await expect(useAuthStore.getState().requestEmailCode('a@b.c')).rejects.toThrow(/not available/);
  mockConfirm.mockRejectedValue(new Error('bad code'));
  await expect(useAuthStore.getState().confirmAccount('a@b.c', '1')).rejects.toThrow('bad code');
  mockResend.mockRejectedValue(new Error('slow'));
  await expect(useAuthStore.getState().resendCode('a@b.c')).rejects.toThrow('slow');
  mockForgot.mockRejectedValue(new Error('no mail'));
  await expect(useAuthStore.getState().requestPasswordReset('a@b.c')).rejects.toThrow('no mail');
  mockReset.mockRejectedValue(new Error('weak'));
  await expect(useAuthStore.getState().resetPassword('a@b.c', '1', 'x')).rejects.toThrow('weak');
  mockConfig.mockRejectedValue(new Error('down'));
  useAuthStore.setState({ tokensLoaded: true });
  await useAuthStore.getState().hydrate();
  expect(useAuthStore.getState().config?.configured).toBe(false);
});
