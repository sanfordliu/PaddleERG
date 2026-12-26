import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { create } from 'zustand';
import {
  completePasskeyRegistration,
  completePasskeySignIn,
  confirmEmailOtp,
  confirmForgotPassword,
  confirmSignUp,
  fetchAuthConfig,
  forgotPassword,
  redeemAuthSession,
  refreshAuthTokens,
  resendConfirmation,
  signInWithPassword,
  signOutRemote,
  signUp,
  startEmailOtp,
  startPasskeyRegistration,
  startPasskeySignIn,
  isChallengeResult,
  isSignedInResult,
  type AuthConfig,
  type AuthTokens,
} from '@/src/auth/api';
import { authAuthorizeUrl, HIDDEN_AUTH_METHODS, type SocialProvider } from '@/src/auth/config';
import { createPasskey, getPasskey, passkeyRequestFromChallenge } from '@/src/auth/webauthn';

const TOKEN_KEY = 'paddleerg-auth-tokens';

async function saveTokens(tokens: AuthTokens | null) {
  const value = tokens ? JSON.stringify(tokens) : null;
  if (Platform.OS === 'web') {
    if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
    return;
  }
  if (value) await SecureStore.setItemAsync(TOKEN_KEY, value);
  else await SecureStore.deleteItemAsync(TOKEN_KEY);
}

async function loadTokens(): Promise<AuthTokens | null> {
  try {
    const raw =
      Platform.OS === 'web'
        ? localStorage.getItem(TOKEN_KEY)
        : await SecureStore.getItemAsync(TOKEN_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AuthTokens;
  } catch {
    return null;
  }
}

function requireTokens(result: Awaited<ReturnType<typeof signInWithPassword>>): AuthTokens {
  if (!isSignedInResult(result)) {
    throw new Error('Sign-in did not complete');
  }
  return result.tokens;
}

interface AuthState {
  tokens: AuthTokens | null;
  config: AuthConfig | null;
  hydrated: boolean;
  status: string | null;
  error: string | null;
  hydrate: () => Promise<void>;
  loadConfig: () => Promise<AuthConfig>;
  clearMessages: () => void;
  signUpWithEmail: (email: string, password: string) => Promise<'confirm_required' | 'confirmed'>;
  confirmAccount: (email: string, code: string) => Promise<void>;
  resendCode: (email: string) => Promise<void>;
  signInPassword: (email: string, password: string) => Promise<void>;
  requestEmailCode: (email: string) => Promise<string>;
  confirmEmailCode: (email: string, session: string, code: string) => Promise<void>;
  signInPasskey: (email: string) => Promise<void>;
  beginSocial: (provider: SocialProvider) => string;
  completeSocialSession: (sid: string) => Promise<void>;
  registerPasskey: () => Promise<void>;
  requestPasswordReset: (email: string) => Promise<void>;
  resetPassword: (email: string, code: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  tokens: null,
  config: null,
  hydrated: false,
  status: null,
  error: null,

  async hydrate() {
    const tokens = await loadTokens();
    let config = get().config;
    try {
      config = await fetchAuthConfig();
    } catch {
      config = { configured: false, methods: HIDDEN_AUTH_METHODS };
    }
    set({ tokens, config, hydrated: true });
  },

  async loadConfig() {
    const config = await fetchAuthConfig();
    set({ config });
    return config;
  },

  clearMessages() {
    set({ status: null, error: null });
  },

  async signUpWithEmail(email, password) {
    set({ error: null, status: 'Creating account…' });
    try {
      const result = await signUp(email, password);
      if (result.status === 'confirmed') {
        set({ status: 'Account created. You can sign in.' });
        return 'confirmed';
      }
      set({ status: 'Check your email for a confirmation code.' });
      return 'confirm_required';
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  async confirmAccount(email, code) {
    set({ error: null, status: 'Confirming account…' });
    try {
      await confirmSignUp(email, code);
      set({ status: 'Email confirmed. Sign in to continue.' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  async resendCode(email) {
    set({ error: null, status: 'Sending a new code…' });
    try {
      await resendConfirmation(email);
      set({ status: 'A new confirmation code is on the way.' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  async signInPassword(email, password) {
    set({ error: null, status: 'Signing in…' });
    try {
      const tokens = requireTokens(await signInWithPassword(email, password));
      await saveTokens(tokens);
      set({ tokens, status: 'Signed in' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  async requestEmailCode(email) {
    set({ error: null, status: 'Sending a sign-in code…' });
    try {
      const result = await startEmailOtp(email);
      if (isSignedInResult(result)) {
        await saveTokens(result.tokens);
        set({ tokens: result.tokens, status: 'Signed in' });
        return '';
      }
      if (!isChallengeResult(result)) {
        throw new Error('Email code sign-in is not available for this account');
      }
      set({ status: 'Enter the code from your email.' });
      return result.session;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  async confirmEmailCode(email, session, code) {
    set({ error: null, status: 'Checking code…' });
    try {
      const tokens = requireTokens(await confirmEmailOtp(email, session, code));
      await saveTokens(tokens);
      set({ tokens, status: 'Signed in' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  async signInPasskey(email) {
    set({ error: null, status: 'Waiting for passkey…' });
    try {
      const result = await startPasskeySignIn(email);
      if (isSignedInResult(result)) {
        await saveTokens(result.tokens);
        set({ tokens: result.tokens, status: 'Signed in' });
        return;
      }
      if (!isChallengeResult(result)) {
        throw new Error('Passkey sign-in is not available for this account');
      }
      const credential = await getPasskey(passkeyRequestFromChallenge(result.challengeParameters ?? {}));
      const tokens = requireTokens(
        await completePasskeySignIn(email, result.session, credential)
      );
      await saveTokens(tokens);
      set({ tokens, status: 'Signed in' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  beginSocial(provider) {
    return authAuthorizeUrl(provider);
  },

  async completeSocialSession(sid) {
    set({ error: null, status: 'Finishing sign-in…' });
    try {
      const tokens = await redeemAuthSession(sid);
      await saveTokens(tokens);
      set({ tokens, status: 'Signed in' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  async registerPasskey() {
    const tokens = get().tokens;
    if (!tokens) throw new Error('Sign in before adding a passkey');
    set({ error: null, status: 'Creating a passkey…' });
    try {
      let accessToken = tokens.accessToken;
      if (tokens.expiresAt < Math.floor(Date.now() / 1000) + 60 && tokens.refreshToken && tokens.username) {
        const next = await refreshAuthTokens(tokens.refreshToken, tokens.username);
        await saveTokens(next);
        set({ tokens: next });
        accessToken = next.accessToken;
      }
      const options = await startPasskeyRegistration(accessToken);
      const credential = await createPasskey(options);
      await completePasskeyRegistration(accessToken, credential);
      set({ status: 'Passkey added. You can use it the next time you sign in.' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  async requestPasswordReset(email) {
    set({ error: null, status: 'Sending a reset code…' });
    try {
      await forgotPassword(email);
      set({ status: 'Check your email for a reset code.' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  async resetPassword(email, code, password) {
    set({ error: null, status: 'Updating password…' });
    try {
      await confirmForgotPassword(email, code, password);
      set({ status: 'Password updated. Sign in with the new password.' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  async logout() {
    const accessToken = get().tokens?.accessToken;
    await saveTokens(null);
    set({ tokens: null, status: 'Signed out', error: null });
    if (accessToken) {
      try {
        await signOutRemote(accessToken);
      } catch {
        // Local sign-out already completed.
      }
    }
  },
}));
