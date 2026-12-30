import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { create } from 'zustand';
import { accountApi, AccountRequestError } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { pushSettingsIfLive } from '@/src/account/settingsSync';
import { currentUserId, useAuthStore } from '@/src/store/authStore';
import {
  pollUpload,
  redeemSession,
  refreshTokens,
  uploadActivity,
  type StravaTokens,
} from '@/src/strava/api';
import { apiUrl } from '@/src/strava/config';
import { beginStravaOAuthState } from '@/src/strava/callback';
import {
  STRAVA_SPORT_OPTIONS,
  stravaAuthorizeUrl,
  type StravaSportType,
} from '@/src/strava/config';
import { buildTcx } from '@/src/strava/tcx';
import type { LiveMetrics, WorkoutSample } from '@/src/ble/types';

const TOKEN_KEY = 'paddleerg-strava-tokens';
const SPORT_KEY = 'paddleerg-sport-type';
const DEFAULT_SPORT: StravaSportType = 'StandUpPaddling';
const isWeb = () => Platform.OS === 'web';

function isSportType(value: unknown): value is StravaSportType {
  return STRAVA_SPORT_OPTIONS.some((s) => s.value === value);
}

async function saveTokens(tokens: StravaTokens | null) {
  if (isWeb() && useAccountStore.getState().live) {
    if (!tokens) return;
    return;
  }
  const value = tokens ? JSON.stringify(tokens) : null;
  if (Platform.OS === 'web') {
    if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
    return;
  }
  if (value) await SecureStore.setItemAsync(TOKEN_KEY, value);
  else await SecureStore.deleteItemAsync(TOKEN_KEY);
}

async function loadTokens(): Promise<StravaTokens | null> {
  try {
    const raw =
      Platform.OS === 'web'
        ? localStorage.getItem(TOKEN_KEY)
        : await SecureStore.getItemAsync(TOKEN_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as StravaTokens;
  } catch {
    return null;
  }
}

async function saveSportType(sport: StravaSportType) {
  if (isWeb() && useAccountStore.getState().live) return;
  if (Platform.OS === 'web') {
    localStorage.setItem(SPORT_KEY, sport);
    return;
  }
  await SecureStore.setItemAsync(SPORT_KEY, sport);
}

async function loadSportType(): Promise<StravaSportType> {
  try {
    const raw =
      Platform.OS === 'web'
        ? localStorage.getItem(SPORT_KEY)
        : await SecureStore.getItemAsync(SPORT_KEY);
    return isSportType(raw) ? raw : DEFAULT_SPORT;
  } catch {
    return DEFAULT_SPORT;
  }
}

async function importStravaSession(sid: string): Promise<void> {
  const res = await fetch(apiUrl(`/strava/session/${encodeURIComponent(sid)}/import`), {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Strava import failed: ${res.status} ${text}`);
  }
}

interface StravaState {
  tokens: StravaTokens | null;
  /** Server-backed connection (web with account storage). */
  serverConnected: boolean;
  sportType: StravaSportType;
  status: string | null;
  hydrate: () => Promise<void>;
  setSportType: (sport: StravaSportType, options?: { skipAccount?: boolean }) => void;
  beginOAuth: () => string;
  beginNativeOAuth: () => Promise<string>;
  completeOAuthSession: (sid: string) => Promise<void>;
  completeServerConnect: () => Promise<void>;
  logout: () => Promise<void>;
  clearStatus: () => void;
  setStatus: (status: string | null) => void;
  shareWorkout: (workout: {
    name: string;
    startedAt: number;
    endedAt: number;
    metrics: LiveMetrics;
    samples: WorkoutSample[];
    sportType?: StravaSportType;
    description?: string;
  }) => Promise<number | null>;
}

async function ensureAccessToken(
  get: () => StravaState,
  set: (partial: Partial<StravaState>) => void
): Promise<string> {
  let tokens = get().tokens;
  if (!tokens) throw new Error('Not connected to Strava');
  const now = Math.floor(Date.now() / 1000);
  if (tokens.expires_at && tokens.expires_at < now + 60) {
    tokens = await refreshTokens(tokens.refresh_token);
    await saveTokens(tokens);
    set({ tokens });
  }
  return tokens.access_token;
}

export const useStravaStore = create<StravaState>((set, get) => ({
  tokens: null,
  serverConnected: false,
  sportType: DEFAULT_SPORT,
  status: null,

  async hydrate() {
    const [tokens, sportType] = await Promise.all([loadTokens(), loadSportType()]);
    let serverConnected = false;
    const user = currentUserId();
    if (isWeb() && user && useAccountStore.getState().live) {
      try {
        const status = await accountApi.getStrava(user);
        serverConnected = status.connected;
        if (serverConnected) {
          await saveTokens(null);
          set({ tokens: null, serverConnected, sportType });
          return;
        }
      } catch {
        // Fall back to local tokens when the server cannot be reached.
      }
    }
    set({ tokens, serverConnected, sportType });
  },

  setSportType(sport, options) {
    set({ sportType: sport });
    void saveSportType(sport);
    const user = currentUserId();
    if (!options?.skipAccount && user) pushSettingsIfLive(user);
  },

  beginOAuth() {
    return stravaAuthorizeUrl(beginStravaOAuthState());
  },

  async beginNativeOAuth() {
    const state = beginStravaOAuthState();
    const user = currentUserId();
    let ticket: string | undefined;
    if (user && useAccountStore.getState().live) {
      const accessToken = await useAuthStore.getState().accessTokenFor(user);
      if (!accessToken) throw new Error('Sign in before connecting Strava');
      const res = await fetch(apiUrl('/strava/native-ticket'), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'x-paddleerg-native': '1',
        },
      });
      if (!res.ok) throw new Error('Sign in before connecting Strava');
      const body = (await res.json()) as { ticket?: string };
      ticket = body.ticket;
    }
    return stravaAuthorizeUrl(state, { native: true, ticket });
  },

  async completeOAuthSession(sid) {
    try {
      set({ status: 'Finishing Strava connection…' });
      const user = currentUserId();
      if (isWeb() && user && useAccountStore.getState().live) {
        await importStravaSession(sid);
        await saveTokens(null);
        set({ tokens: null, serverConnected: true, status: 'Connected to Strava' });
        return;
      }
      const tokens = await redeemSession(sid);
      await saveTokens(tokens);
      set({ tokens, serverConnected: false, status: 'Connected to Strava' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ status: message });
      throw e;
    }
  },

  async completeServerConnect() {
    try {
      set({ status: 'Finishing Strava connection…' });
      if (!useAuthStore.getState().tokensLoaded) {
        await useAuthStore.getState().hydrate();
      }
      if (!useAccountStore.getState().checked) {
        await useAccountStore.getState().check();
      }
      const user = currentUserId();
      if (!(isWeb() && user && useAccountStore.getState().live)) {
        throw new Error('Sign in before connecting Strava');
      }
      const status = await accountApi.getStrava(user);
      if (!status.connected) {
        throw new Error('Strava connection was not saved');
      }
      await saveTokens(null);
      set({ tokens: null, serverConnected: true, status: 'Connected to Strava' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      set({ status: message });
      throw e;
    }
  },

  async logout() {
    const user = currentUserId();
    if (isWeb() && user && get().serverConnected) {
      try {
        await accountApi.clearStrava(user);
      } catch (e) {
        if (!(e instanceof AccountRequestError)) throw e;
      }
    }
    await saveTokens(null);
    set({ tokens: null, serverConnected: false, status: 'Signed out' });
  },

  clearStatus() {
    set({ status: null });
  },

  setStatus(status) {
    set({ status });
  },

  async shareWorkout(workout) {
    set({ status: 'Uploading to Strava…' });
    const sportType = workout.sportType ?? get().sportType;
    const sportLabel =
      STRAVA_SPORT_OPTIONS.find((s) => s.value === sportType)?.label ?? sportType;
    const name = workout.name.includes(sportLabel)
      ? workout.name
      : `${sportLabel} · ${workout.name}`;
    const tcx = buildTcx({
      name,
      sport: 'Other',
      startedAt: workout.startedAt,
      endedAt: workout.endedAt,
      metrics: workout.metrics,
      samples: workout.samples,
    });

    const user = currentUserId();
    if (isWeb() && user && get().serverConnected) {
      try {
        const polled = await accountApi.uploadStrava(user, { tcx, name });
        set({
          status: polled.activity_id
            ? `Uploaded activity #${polled.activity_id}`
            : `Upload status: ${polled.status}`,
        });
        return polled.activity_id;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        set({ status: `Upload error: ${message}` });
        throw e;
      }
    }

    try {
      const accessToken = await ensureAccessToken(get, set);
      const upload = await uploadActivity({
        accessToken,
        tcx,
        name,
        sportType,
        description: workout.description,
        externalId: `paddleerg-${workout.startedAt}`,
      });
      const polled = await pollUpload(accessToken, upload.id);
      if (polled.error) {
        set({ status: `Upload error: ${polled.error}` });
        throw new Error(polled.error);
      }
      set({
        status: polled.activity_id
          ? `Uploaded activity #${polled.activity_id}`
          : `Upload status: ${polled.status}`,
      });
      return polled.activity_id;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!get().status?.startsWith('Upload error:')) {
        set({ status: `Upload error: ${message}` });
      }
      throw e;
    }
  },
}));

export { STRAVA_SPORT_OPTIONS };

/** True when Strava can receive an upload. */
export function stravaReady(): boolean {
  const { tokens, serverConnected } = useStravaStore.getState();
  return serverConnected || Boolean(tokens);
}