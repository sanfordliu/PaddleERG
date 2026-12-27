import { AccountRequestError, accountApi, type JsonDocument } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { useLayoutStore } from '@/src/store/layoutStore';
import { useSharePreferenceStore } from '@/src/store/sharePreferenceStore';
import { currentUserId } from '@/src/store/authStore';
import { resolveMaxHr } from '@/src/metrics/bandDefaults';
import { useAthleteStore, type HeartRateValueSource } from '@/src/store/athleteStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import {
  forgetLibraryVersions,
  libraryVersion,
  rememberLibraryVersion,
  removeLibraryWorkout,
} from '@/src/account/libraryAccount';
import { parseLibraryAi, useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import { useStravaStore, STRAVA_SPORT_OPTIONS } from '@/src/store/stravaStore';
import type { StravaSportType } from '@/src/strava/config';
import { Platform } from 'react-native';

type Versioned = { version: number | null };

const versions = new Map<string, number>();
let syncedUser: string | null = null;

function sportType(value: unknown): StravaSportType | null {
  return STRAVA_SPORT_OPTIONS.some((s) => s.value === value) ? (value as StravaSportType) : null;
}

async function pushDoc(
  userId: string,
  key: string,
  put: (body: Record<string, unknown>) => Promise<{ version: number }>,
  body: Record<string, unknown>
): Promise<void> {
  const expected = versions.get(key) ?? null;
  try {
    const result = await put({ ...body, version: expected });
    versions.set(key, result.version);
  } catch (e) {
    if (!(e instanceof AccountRequestError) || e.kind !== 'retry') throw e;
    // Conflict: server changed it — a later sync can reconcile.
  }
}

function applySettings(data: { shareOnSave?: boolean; stravaSportType?: string } | null) {
  if (!data) return;
  if (typeof data.shareOnSave === 'boolean') {
    useSharePreferenceStore.getState().setShareOnSave(data.shareOnSave);
  }
  const sport = sportType(data.stravaSportType);
  if (sport) useStravaStore.getState().setSportType(sport, { skipAccount: true });
}

function maxHeartRateRecord(): { bpm: number; source: HeartRateValueSource } | null {
  const { profile, hrZones } = useAthleteStore.getState();
  const measured = useTrainingStore.getState().bands.maxHr;
  if (hrZones.maxHr != null) return { bpm: hrZones.maxHr, source: 'user' };
  if (measured) {
    return { bpm: resolveMaxHr(hrZones, profile.birthYear, measured), source: 'measured' };
  }
  if (profile.birthYear != null) {
    return { bpm: resolveMaxHr(hrZones, profile.birthYear, null), source: 'age' };
  }
  return null;
}

function profileDocument() {
  const athlete = useAthleteStore.getState();
  const resting = athlete.profile.restingHeartRateBpm;
  return {
    profile: {
      ...athlete.profile,
      restingHeartRateSource: resting != null ? ('user' as const) : null,
      maxHeartRate: maxHeartRateRecord(),
    },
    bands: athlete.bands,
    hrZones: athlete.hrZones,
  };
}

function applyProfile(data: Record<string, unknown> | null) {
  if (!data) return;
  const athlete = useAthleteStore.getState();
  if (data.profile && typeof data.profile === 'object') {
    const { restingHeartRateSource: _r, maxHeartRate: _m, ...profile } = data.profile as Record<
      string,
      unknown
    >;
    athlete.setProfile(profile as Parameters<typeof athlete.setProfile>[0]);
  }
  if (data.bands && typeof data.bands === 'object') {
    useAthleteStore.setState({ bands: data.bands as typeof athlete.bands });
  }
  if (data.hrZones && typeof data.hrZones === 'object') {
    athlete.setHrZones(data.hrZones as Parameters<typeof athlete.setHrZones>[0]);
  }
}

function applyLayout(data: { tileIds?: unknown } | null) {
  if (!data || !Array.isArray(data.tileIds)) return;
  useLayoutStore.setState({ tileIds: data.tileIds as ReturnType<typeof useLayoutStore.getState>['tileIds'] });
}

function applyTraining(data: Record<string, unknown> | null) {
  if (!data) return;
  const { bands, since, applied, asking } = data;
  if (bands && since && applied && asking) {
    useTrainingStore.setState((s) => ({
      ...s,
      bands: bands as typeof s.bands,
      since: since as typeof s.since,
      applied: applied as typeof s.applied,
      asking: asking as typeof s.asking,
    }));
  }
}

async function reconcileDocument<T extends Record<string, unknown> | null>(
  userId: string,
  key: string,
  get: () => Promise<JsonDocument | null>,
  put: (body: Record<string, unknown>) => Promise<{ version: number }>,
  local: Record<string, unknown>,
  apply: (data: Record<string, unknown> | null) => void
): Promise<void> {
  let remote: JsonDocument | null;
  try {
    remote = await get();
  } catch (e) {
    if (
      e instanceof AccountRequestError &&
      (e.kind === 'off' || e.kind === 'signin' || e.kind === 'offline')
    )
      return;
    throw e;
  }
  if (!remote) {
    if (Object.keys(local).length) await pushDoc(userId, key, put, local);
    return;
  }
  const known = versions.get(key);
  if (known == null || known < remote.version) {
    apply(remote.data as Record<string, unknown>);
    versions.set(key, remote.version);
    return;
  }
  if (known === remote.version) return;
  await pushDoc(userId, key, put, local);
}

async function reconcileLibrary(userId: string): Promise<void> {
  let remote;
  try {
    remote = await accountApi.listLibrary(userId);
  } catch (e) {
    if (
      e instanceof AccountRequestError &&
      (e.kind === 'off' || e.kind === 'signin' || e.kind === 'offline')
    )
      return;
    throw e;
  }
  const store = useWorkoutLibraryStore.getState();
  const deleted = new Set(store.deletedIds);
  const byId = new Map(store.workouts.map((w) => [w.id, w]));

  for (const entry of remote.workouts) {
    rememberLibraryVersion(entry.id, entry.version);
    if (deleted.has(entry.id)) {
      await removeLibraryWorkout(entry.id);
      continue;
    }
    const ai = parseLibraryAi(entry.ai);
    if (!byId.has(entry.id)) {
      store.saveWorkout(entry.workout as Parameters<typeof store.saveWorkout>[0], ai);
    } else if (ai) {
      store.saveAiMeta(entry.id, ai);
    }
  }

  const onServer = new Set(remote.workouts.map((w) => w.id));
  for (const workout of store.workouts) {
    if (onServer.has(workout.id) && libraryVersion(workout.id) != null) continue;
    try {
      const pushed = await accountApi.putLibrary(userId, workout.id, {
        workout,
        ai: store.aiById[workout.id] ?? null,
        version: libraryVersion(workout.id),
      });
      rememberLibraryVersion(workout.id, pushed.version);
    } catch {
      // Keep on device until the server confirms.
    }
  }
  for (const id of store.deletedIds) {
    if (onServer.has(id)) await removeLibraryWorkout(id);
    else store.confirmDeleted(id);
  }
}

/** Pulls and pushes settings, athlete data, layout, training and library for one signed-in user. */
export async function syncAccountDocuments(userId: string): Promise<void> {
  if (syncedUser === userId) return;
  if (!useAccountStore.getState().live) return;
  if (currentUserId() !== userId) return;

  try {
    await runDocumentSync(userId);
    syncedUser = userId;
  } catch (e) {
    if (e instanceof AccountRequestError && (e.kind === 'offline' || e.kind === 'retry')) return;
    throw e;
  }
}

async function runDocumentSync(userId: string): Promise<void> {
  const shareOnSave = useSharePreferenceStore.getState().shareOnSave;
  const stravaSportType = useStravaStore.getState().sportType;
  await reconcileDocument(
    userId,
    'settings',
    () => accountApi.getSettings(userId),
    (body) => accountApi.putSettings(userId, body),
    { shareOnSave, stravaSportType },
    applySettings
  );

  await reconcileDocument(
    userId,
    'profile',
    () => accountApi.getProfile(userId),
    (body) => accountApi.putProfile(userId, body),
    profileDocument(),
    (data) => applyProfile((data as Record<string, unknown>) ?? null)
  );

  await reconcileDocument(
    userId,
    'layout',
    () => accountApi.getLayout(userId),
    (body) => accountApi.putLayout(userId, body),
    { tileIds: useLayoutStore.getState().tileIds },
    (data) => applyLayout(data as { tileIds?: unknown })
  );

  const training = useTrainingStore.getState();
  const { efforts: _e, testDismissedAt: _t, owner: _o, others: _x, ...trainingBody } = training;
  await reconcileDocument(
    userId,
    'training',
    () => accountApi.getTraining(userId),
    (body) => accountApi.putTraining(userId, body),
    trainingBody as Record<string, unknown>,
    (data) => applyTraining((data as Record<string, unknown>) ?? null)
  );

  await reconcileLibrary(userId);
}


export function resetDocumentSync(): void {
  syncedUser = null;
  versions.clear();
  forgetLibraryVersions();
}

/** Web pushes preference changes to the account when storage is live. */
export function pushSettingsIfLive(userId: string): void {
  if (Platform.OS !== 'web' || !useAccountStore.getState().live) return;
  if (currentUserId() !== userId) return;
  void pushDoc(
    userId,
    'settings',
    (body) => accountApi.putSettings(userId, body),
    {
      shareOnSave: useSharePreferenceStore.getState().shareOnSave,
      stravaSportType: useStravaStore.getState().sportType,
    }
  );
}