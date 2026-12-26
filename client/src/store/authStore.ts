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
  AuthApiError,
  isChallengeResult,
  isSignedInResult,
  type AuthConfig,
  type AuthTokens,
} from '@/src/auth/api';
import { authAuthorizeUrl, HIDDEN_AUTH_METHODS, type SocialProvider } from '@/src/auth/config';
import { createPasskey, getPasskey, passkeyRequestFromChallenge } from '@/src/auth/webauthn';

const TOKEN_KEY = 'paddleerg-auth-tokens';

/** Tells other tabs that someone signed in or out, also when localStorage did not change. */
const channel =
  Platform.OS === 'web' && typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel(TOKEN_KEY)
    : null;

async function saveTokens(tokens: AuthTokens | null) {
  await storeTokens(tokens);
  const user = tokens?.sub ?? null;
  if (user !== currentUserId()) channel?.postMessage(user);
}

async function storeTokens(tokens: AuthTokens | null) {
  const value = tokens ? JSON.stringify(tokens) : null;
  if (Platform.OS === 'web') {
    sessionStorage.removeItem(TOKEN_KEY);
    if (!value) {
      localStorage.removeItem(TOKEN_KEY);
      return;
    }
    try {
      localStorage.setItem(TOKEN_KEY, value);
    } catch {
      // Workouts can fill localStorage, and signing in is how they get out of it. This tab has a
      // separate allowance. Without it too, the sign-in lasts until the page reloads.
      localStorage.removeItem(TOKEN_KEY);
      try {
        sessionStorage.setItem(TOKEN_KEY, value);
      } catch {}
    }
    return;
  }
  if (value) await SecureStore.setItemAsync(TOKEN_KEY, value);
  else await SecureStore.deleteItemAsync(TOKEN_KEY);
}

async function loadTokens(): Promise<AuthTokens | null> {
  try {
    const raw =
      Platform.OS === 'web'
        ? (localStorage.getItem(TOKEN_KEY) ?? sessionStorage.getItem(TOKEN_KEY))
        : await SecureStore.getItemAsync(TOKEN_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AuthTokens;
  } catch {
    return null;
  }
}

const REFRESH_MARGIN_SECONDS = 60;
let refreshing: { from: string; result: Promise<AuthTokens | null> } | null = null;

/** Refreshes once however many requests need it. Null when the user must sign in again. */
function refreshOnce(tokens: AuthTokens): Promise<AuthTokens | null> {
  const { refreshToken, username } = tokens;
  if (refreshing?.from === refreshToken) return refreshing.result;
  const run = async (): Promise<AuthTokens | null> => {
    const isCurrent = () => useAuthStore.getState().tokens?.refreshToken === refreshToken;
    let next: AuthTokens | null = null;
    try {
      if (refreshToken && username) next = await refreshAuthTokens(refreshToken, username);
    } catch (e) {
      if (!(e instanceof AuthApiError) || !e.signInEnded) throw e;
    }
    // The user may have signed out, or someone else in, while this was running.
    if (!isCurrent()) return null;
    await saveTokens(next);
    useAuthStore.setState(
      next ? { tokens: next } : { tokens: null, status: 'Your sign-in expired. Sign in again.' }
    );
    return next;
  };
  const result = run().finally(() => {
    refreshing = null;
  });
  refreshing = { from: refreshToken, result };
  return result;
}

/** Cognito user ID, or null when signed out. */
export function currentUserId(): string | null {
  return useAuthStore.getState().tokens?.sub ?? null;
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
  /** True once a saved sign-in was looked for on the device. Earlier than `hydrated`. */
  tokensLoaded: boolean;
  status: string | null;
  error: string | null;
  hydrate: () => Promise<void>;
  /**
   * Access token of one user, refreshed when needed or forced. Null when that user is not signed
   * in, so data of one user is never sent as another.
   */
  accessTokenFor: (userId: string, force?: boolean) => Promise<string | null>;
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
  tokensLoaded: false,
  status: null,
  error: null,

  async hydrate() {
    // Set before the request, which can take long or fail without a connection.
    // Only once: a sign-in that no storage had room for is kept only here.
    if (!get().tokensLoaded) set({ tokens: await loadTokens(), tokensLoaded: true });
    let config = get().config;
    try {
      config = await fetchAuthConfig();
    } catch {
      config = { configured: false, methods: HIDDEN_AUTH_METHODS };
    }
    set({ config, hydrated: true });
  },

  async accessTokenFor(userId, force = false) {
    const { tokens } = get();
    if (!tokens || tokens.sub !== userId) return null;
    const fresh = tokens.expiresAt > Date.now() / 1000 + REFRESH_MARGIN_SECONDS;
    if (fresh && !force) return tokens.accessToken;
    const next = await refreshOnce(tokens);
    return next?.sub === userId ? next.accessToken : null;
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
      const accessToken = tokens.sub
        ? await get().accessTokenFor(tokens.sub)
        : tokens.accessToken;
      if (!accessToken) throw new Error('Your sign-in expired. Sign in again.');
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

// Another tab signed in or out. Without this, this tab would go on as the previous user.
if (Platform.OS === 'web' && typeof window !== 'undefined') {
  const reload = () => {
    // This tab's own copy is from before the change.
    sessionStorage.removeItem(TOKEN_KEY);
    void loadTokens().then((tokens) => useAuthStore.setState({ tokens }));
  };
  window.addEventListener('storage', (event) => {
    if (event.key === TOKEN_KEY || event.key === null) reload();
  });
  if (channel) {
    channel.onmessage = ({ data: user }: MessageEvent<string | null>) => {
      if (user !== currentUserId()) reload();
    };
  }
}
