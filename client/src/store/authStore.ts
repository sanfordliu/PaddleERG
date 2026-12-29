import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { create } from 'zustand';
import {
  claimAuthSession,
  completePasskeyRegistration,
  completePasskeySignIn,
  confirmEmailOtp,
  confirmForgotPassword,
  confirmSignUp,
  fetchAuthConfig,
  fetchAuthMe,
  forgotPassword,
  importAuthSession,
  listPasskeys as fetchPasskeys,
  refreshAuthTokens,
  refreshSession,
  redeemAuthSession,
  resendConfirmation,
  revokePasskey as deletePasskey,
  signInWithPassword,
  signOutRemote,
  signUp,
  startEmailOtp,
  startPasskeyRegistration,
  startPasskeySignIn,
  AuthApiError,
  isChallengeResult,
  isSignedInResult,
  tokensFromSignIn,
  userFromSignIn,
  type AuthConfig,
  type AuthTokens,
  type PasskeyCredential,
  type SessionUser,
} from '@/src/auth/api';
import { authAuthorizeUrl, HIDDEN_AUTH_METHODS, type SocialProvider } from '@/src/auth/config';
import { resolvePasskeyUsername } from '@/src/auth/passkeyUsername';
import {
  clearRememberedEmail,
  loadRememberedEmail,
  rememberSignInEmail,
} from '@/src/auth/rememberedEmail';
import {
  createPasskey,
  getPasskey,
  passkeyOptionsFromSignInResult,
  probeDiscoverablePasskeyUsername,
} from '@/src/auth/webauthn';

const TOKEN_KEY = 'paddleerg-auth-tokens';
/** Set when this tab starts social sign-in so a foreign sid link cannot claim a session. */
const OAUTH_PENDING = 'paddleerg-oauth-pending';
let nativeSocialPending = false;
const SESSION_USER_KEY = 'paddleerg-session-user';

/** Tells other tabs that someone signed in or out, also when localStorage did not change. */
const channel =
  Platform.OS === 'web' && typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel(TOKEN_KEY)
    : null;

const isWebClient = () => Platform.OS === 'web';

async function notifyUserChange(user: string | null) {
  if (user !== currentUserId()) channel?.postMessage(user);
}

async function saveTokens(tokens: AuthTokens | null) {
  if (isWebClient()) return;
  await storeTokens(tokens);
  await notifyUserChange(tokens?.sub ?? null);
}

async function saveSessionUser(user: SessionUser | null) {
  if (!isWebClient()) return;
  storeSessionUser(user);
  await notifyUserChange(user?.userId ?? null);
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

function storeSessionUser(user: SessionUser | null) {
  if (!isWebClient()) return;
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
  if (user) localStorage.setItem(SESSION_USER_KEY, JSON.stringify(user));
  else localStorage.removeItem(SESSION_USER_KEY);
}

function loadSessionUser(): SessionUser | null {
  try {
    const raw = localStorage.getItem(SESSION_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SessionUser;
    return parsed?.userId ? parsed : null;
  } catch {
    return null;
  }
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
let refreshingSession: Promise<SessionUser | null> | null = null;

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

function refreshSessionOnce(): Promise<SessionUser | null> {
  if (refreshingSession) return refreshingSession;
  const run = async (): Promise<SessionUser | null> => {
    const isCurrent = () => Boolean(useAuthStore.getState().sessionUser);
    let next: SessionUser | null = null;
    try {
      next = await refreshSession();
    } catch (e) {
      if (!(e instanceof AuthApiError) || !e.signInEnded) throw e;
    }
    if (!isCurrent()) return null;
    if (next) {
      storeSessionUser(next);
      useAuthStore.setState({ sessionUser: next });
    } else {
      storeSessionUser(null);
      useAuthStore.setState({
        sessionUser: null,
        status: 'Your sign-in expired. Sign in again.',
      });
    }
    return next;
  };
  refreshingSession = run().finally(() => {
    refreshingSession = null;
  });
  return refreshingSession;
}

/** Cognito user ID, or null when signed out. */
export function currentUserId(): string | null {
  const { tokens, sessionUser } = useAuthStore.getState();
  return isWebClient() ? (sessionUser?.userId ?? null) : (tokens?.sub ?? null);
}

export function isSignedIn(): boolean {
  return Boolean(currentUserId());
}

export function signedInEmail(): string | null {
  const { tokens, sessionUser } = useAuthStore.getState();
  return isWebClient() ? (sessionUser?.email ?? null) : (tokens?.email ?? null);
}

async function applySignIn(result: Awaited<ReturnType<typeof signInWithPassword>>) {
  if (!isSignedInResult(result)) throw new Error('Sign-in did not complete');
  if (isWebClient()) {
    const user = userFromSignIn(result);
    if (!user) throw new Error('Sign-in did not complete');
    await saveSessionUser(user);
    await rememberSignInEmail(user.email);
    return { sessionUser: user, tokens: null as AuthTokens | null };
  }
  const tokens = tokensFromSignIn(result);
  if (!tokens) throw new Error('Sign-in did not complete');
  await saveTokens(tokens);
  await rememberSignInEmail(tokens.email);
  return { tokens, sessionUser: null as SessionUser | null };
}

interface AuthState {
  tokens: AuthTokens | null;
  sessionUser: SessionUser | null;
  config: AuthConfig | null;
  hydrated: boolean;
  tokensLoaded: boolean;
  status: string | null;
  error: string | null;
  hydrate: () => Promise<void>;
  accessTokenFor: (userId: string, force?: boolean) => Promise<string | null>;
  loadConfig: () => Promise<AuthConfig>;
  clearMessages: () => void;
  signUpWithEmail: (email: string, password: string) => Promise<'confirm_required' | 'confirmed'>;
  confirmAccount: (email: string, code: string) => Promise<void>;
  resendCode: (email: string) => Promise<void>;
  signInPassword: (email: string, password: string) => Promise<void>;
  requestEmailCode: (email: string) => Promise<string>;
  confirmEmailCode: (email: string, session: string, code: string) => Promise<void>;
  signInPasskey: (typedEmail?: string) => Promise<void>;
  beginSocial: (provider: SocialProvider) => string;
  completeSocialSession: (sid: string) => Promise<void>;
  registerPasskey: () => Promise<void>;
  listPasskeys: () => Promise<PasskeyCredential[]>;
  revokePasskey: (credentialId: string) => Promise<void>;
  requestPasswordReset: (email: string) => Promise<void>;
  resetPassword: (email: string, code: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

export function selectAuthUserId(s: Pick<AuthState, 'sessionUser' | 'tokens'>): string | null {
  return s.sessionUser?.userId ?? s.tokens?.sub ?? null;
}

export function selectSignedIn(s: Pick<AuthState, 'sessionUser' | 'tokens'>): boolean {
  return Boolean(selectAuthUserId(s));
}

export function selectAuthEmail(s: Pick<AuthState, 'sessionUser' | 'tokens'>): string | null {
  return s.sessionUser?.email ?? s.tokens?.email ?? null;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  tokens: null,
  sessionUser: null,
  config: null,
  hydrated: false,
  tokensLoaded: false,
  status: null,
  error: null,

  async hydrate() {
    if (!get().tokensLoaded) {
      if (isWebClient()) {
        const legacy = await loadTokens();
        let sessionUser: SessionUser | null = loadSessionUser();
        try {
          if (legacy?.accessToken && legacy.refreshToken) {
            try {
              sessionUser = await importAuthSession(legacy);
              storeTokens(null);
            } catch {
              sessionUser = (await fetchAuthMe()) ?? sessionUser;
            }
          } else if (!sessionUser) {
            sessionUser = await fetchAuthMe();
            if (sessionUser) storeSessionUser(sessionUser);
          }
        } catch {
          // A failed session check must not leave the app waiting to start.
          sessionUser = sessionUser ?? null;
        }
        set({ sessionUser, tokens: null, tokensLoaded: true });
      } else {
        set({ tokens: await loadTokens(), tokensLoaded: true });
      }
    }
    let config = get().config;
    try {
      config = await fetchAuthConfig();
    } catch {
      config = { configured: false, methods: HIDDEN_AUTH_METHODS };
    }
    set({ config, hydrated: true });
  },

  async accessTokenFor(userId, force = false) {
    if (isWebClient()) return null;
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
      const signedIn = await applySignIn(await signInWithPassword(email, password));
      set({ ...signedIn, status: null });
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
        const signedIn = await applySignIn(result);
        set({ ...signedIn, status: null });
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
      const signedIn = await applySignIn(await confirmEmailOtp(email, session, code));
      set({ ...signedIn, status: null });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  async signInPasskey(typedEmail) {
    set({ error: null, status: 'Waiting for passkey…' });
    try {
      const resolved = await resolvePasskeyUsername({
        typedEmail,
        rememberedEmail: await loadRememberedEmail(),
        probe: probeDiscoverablePasskeyUsername,
      });
      const username = resolved.username;
      const result = await startPasskeySignIn(username);
      if (isSignedInResult(result)) {
        const signedIn = await applySignIn(result);
        set({ ...signedIn, status: null });
        return;
      }
      if (!isChallengeResult(result)) {
        throw new Error('Passkey sign-in is not available for this account');
      }
      const credential = await getPasskey(passkeyOptionsFromSignInResult(result));
      const signedIn = await applySignIn(
        await completePasskeySignIn(username, result.session, credential)
      );
      set({ ...signedIn, status: null });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  beginSocial(provider) {
    if (isWebClient()) sessionStorage.setItem(OAUTH_PENDING, String(Date.now()));
    else nativeSocialPending = true;
    return authAuthorizeUrl(provider);
  },

  async completeSocialSession(sid) {
    set({ error: null, status: 'Finishing sign-in…' });
    try {
      if (isWebClient()) {
        if (!sessionStorage.getItem(OAUTH_PENDING)) {
          throw new Error('Start sign-in from the app instead of opening a link.');
        }
        sessionStorage.removeItem(OAUTH_PENDING);
        const user = await claimAuthSession(sid);
        await saveSessionUser(user);
        await rememberSignInEmail(user.email);
        set({ sessionUser: user, tokens: null, status: null });
        return;
      }
      if (!nativeSocialPending) {
        throw new Error('Start sign-in from the app instead of opening a link.');
      }
      nativeSocialPending = false;
      const tokens = await redeemAuthSession(sid);
      await saveTokens(tokens);
      await rememberSignInEmail(tokens.email);
      set({ tokens, sessionUser: null, status: null });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ error: message, status: null });
      throw e;
    }
  },

  async registerPasskey() {
    set({ error: null, status: 'Creating a passkey…' });
    try {
      const accessToken = await accessTokenForPasskeyRequest(get, 'Sign in before adding a passkey');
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

  async listPasskeys() {
    const accessToken = await accessTokenForPasskeyRequest(get, 'Sign in before viewing passkeys');
    return fetchPasskeys(accessToken);
  },

  async revokePasskey(credentialId) {
    set({ error: null, status: 'Removing passkey…' });
    try {
      const accessToken = await accessTokenForPasskeyRequest(get, 'Sign in before removing a passkey');
      await deletePasskey(accessToken, credentialId);
      set({ status: 'Passkey removed. You can still sign in with email.' });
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
    await saveSessionUser(null);
    await clearRememberedEmail();
    set({ tokens: null, sessionUser: null, status: 'Signed out', error: null });
    try {
      await signOutRemote(isWebClient() ? undefined : accessToken);
    } catch {
      // Local sign-out already completed.
    }
  },
}));

async function accessTokenForPasskeyRequest(
  get: () => AuthState,
  signedOutMessage: string
): Promise<string | undefined> {
  if (isWebClient()) {
    // Web keeps tokens in an httpOnly cookie; the API reads that session.
    if (!get().sessionUser) throw new Error(signedOutMessage);
    return undefined;
  }
  const tokens = get().tokens;
  if (!tokens) throw new Error(signedOutMessage);
  const accessToken =
    (tokens.sub ? await get().accessTokenFor(tokens.sub) : tokens.accessToken) ?? undefined;
  if (!accessToken) throw new Error('Your sign-in expired. Sign in again.');
  return accessToken;
}

export async function ensureWebSessionFresh(): Promise<void> {
  if (!isWebClient()) return;
  const { sessionUser } = useAuthStore.getState();
  if (!sessionUser) return;
  const exp = sessionUser.accessTokenExpiresAt;
  if (exp && exp > Date.now() + REFRESH_MARGIN_SECONDS * 1000) return;
  await refreshSessionOnce();
}

if (Platform.OS === 'web' && typeof window !== 'undefined') {
  const reload = () => {
    sessionStorage.removeItem(TOKEN_KEY);
    const user = loadSessionUser();
    void fetchAuthMe().then((live) => {
      useAuthStore.setState({
        sessionUser: live ?? user,
        tokens: null,
      });
    });
  };
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_USER_KEY || event.key === TOKEN_KEY || event.key === null) reload();
  });
  if (channel) {
    channel.onmessage = ({ data: user }: MessageEvent<string | null>) => {
      if (user !== currentUserId()) reload();
    };
  }
}