import { AppState } from 'react-native';
import { useAccountStore } from '@/src/account/accountStore';
import { clearCoachingCache, useCoachingCache } from '@/src/account/coachingCache';
import { currentCoachingTargets, effectiveTarget, refreshCoachingTargets } from '@/src/account/coachingTargets';
import { TARGET_METRIC_IDS } from '@/src/metrics/bands';
import { syncBands } from '@/src/account/bandSync';
import { watchLibraryAccount } from '@/src/account/libraryAccount';
import { resetDocumentSync, syncAccountDocuments } from '@/src/account/settingsSync';
import { useHistoryStore } from '@/src/account/historyStore';
import {
  addPending,
  claimPending,
  configurePending,
  deletePending,
  loadPending,
  sendPending,
  storeUnsaved,
  usePendingStore,
} from '@/src/account/pendingStore';
import { resolveMaxHr } from '@/src/metrics/bandDefaults';
import { useAthleteStore } from '@/src/store/athleteStore';
import { currentUserId, useAuthStore } from '@/src/store/authStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import type { SavedWorkout, WorkoutDetails } from '@/src/store/workoutRecord';
import { useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { isInProgress } from '@/src/store/workoutSession';
import type { StravaSportType } from '@/src/strava/config';

/** How long Save waits to learn whether accounts are live. */
const CHECK_TIMEOUT_MS = 5000;

let started = false;
let ready = false;

/** Details to keep with a workout, including the bands and erg in use right now. */
export function currentDetails(
  sportType: StravaSportType,
  effortRating: number | null
): WorkoutDetails {
  const { profile, hrZones, bands: storedTargets } = useAthleteStore.getState();
  const { bands } = useTrainingStore.getState();
  const derived = currentCoachingTargets(sportType);
  const targets = derived
    ? Object.fromEntries(
        TARGET_METRIC_IDS.map((id) => [
          id,
          effectiveTarget(storedTargets[id], id, bands[sportType]?.value, derived),
        ])
      )
    : storedTargets;
  // A planned workout is recorded under the sport of its plan.
  const session = useWorkoutStore.getState();
  const plannedSport = session.intervalRun?.workout.coaching?.sport;
  const plannedBaseline = plannedSport
    ? useCoachingCache.getState().baseline?.baselines[plannedSport]
    : null;
  return {
    sportType: plannedSport ?? sportType,
    effortRating,
    context: {
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
      ergName: useWorkoutStore.getState().device?.name || null,
      bands: {
        version: 1,
        maxHrBpm: resolveMaxHr(hrZones, profile.birthYear, bands.maxHr),
        thresholdPaceSecondsPer500m: plannedSport
          ? plannedBaseline
            ? Math.round(500 / plannedBaseline.thresholdSpeed)
            : null
          : (bands[sportType]?.value ?? null),
        hrZones,
        targets,
      },
    },
  };
}

function open(): SavedWorkout | null {
  const { sessionSaved, lastSavedSummary } = useWorkoutStore.getState();
  return sessionSaved && lastSavedSummary && 'id' in lastSavedSummary ? lastSavedSummary : null;
}

async function addToOutbox(workout: SavedWorkout, owner: string | null): Promise<boolean> {
  const onDevice = await addPending(workout, owner);
  // It can be confirmed already.
  const { savedTo, markSaved } = useWorkoutStore.getState();
  if (onDevice && savedTo !== 'account') markSaved(workout.id, 'sending');
  return onDevice;
}

function saveToAccount(details: WorkoutDetails): Promise<boolean> | null {
  const session = useWorkoutStore.getState();
  const owner = session.sessionOwner ?? currentUserId();
  const workout = session.saveWorkout(details, 'sending');
  if (!workout) return null;
  useTrainingStore.getState().addWorkouts([workout], owner);
  return addToOutbox(workout, owner);
}

/**
 * Saves the finished session: to the account once accounts are live, otherwise on the device. If
 * the server has not said which, it waits a little, then goes by the last known answer.
 */
export async function saveSession(details: WorkoutDetails): Promise<void> {
  const account = useAccountStore.getState();
  if (!account.checked) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CHECK_TIMEOUT_MS);
    });
    await Promise.race([account.check(), timeout]);
    clearTimeout(timer);
  }
  if (useAccountStore.getState().live) {
    saveToAccount(details);
    return;
  }
  const saved = useWorkoutStore.getState().saveWorkout(details);
  // Accounts can be switched off again. The user's bands stay in use, so they need this too.
  const { owner, addWorkouts } = useTrainingStore.getState();
  if (saved && owner) addWorkouts([saved], owner);
}

/** Puts the previous user's session away before someone else can see or save it. */
function putAwaySession(): void {
  const { phase, finishWorkout, clearSaved } = useWorkoutStore.getState();
  if (isInProgress(phase)) finishWorkout();
  const { sessionSaved, samples } = useWorkoutStore.getState();
  if (!sessionSaved && samples.length > 0) {
    saveToAccount(currentDetails(useStravaStore.getState().sportType, null));
  }
  clearSaved();
}

/** Makes the open session, bands and history match the signed-in user. Safe to call at any time. */
function reconcile(): void {
  if (!ready) return;
  const { live } = useAccountStore.getState();
  const user = currentUserId();
  const training = useTrainingStore.getState();
  const isPending = (id: string) =>
    usePendingStore.getState().pending.some((p) => p.id === id);

  // The page closed between Save and the outbox. Sending again never makes a copy.
  const unsent = open();
  if (unsent && useWorkoutStore.getState().savedTo === 'sending' && !isPending(unsent.id)) {
    void addToOutbox(unsent, useWorkoutStore.getState().sessionOwner);
  }

  const session = useWorkoutStore.getState();
  if (live && session.phase !== 'idle') {
    const previous = session.sessionOwner;
    if (previous && user && previous !== user) putAwaySession();
    // Signed out: the workout is safe, so do not leave it on the screen.
    else if (previous && !user && session.sessionSaved) session.clearSaved();
    else if (!previous && user) useWorkoutStore.setState({ sessionOwner: user });
  }
  training.switchTo(live || training.owner === user ? user : null);
  useHistoryStore.getState().setUser(live ? user : null);

  const workout = open();
  const pending = usePendingStore.getState().pending.find((p) => p.id === workout?.id);
  // Saved while signed out, and still open: the person who then signs in is the one who saved it.
  if (live && workout && user && pending?.owner === null) {
    training.removeWorkouts([workout.id], null);
    training.addWorkouts([workout], user);
    void claimPending([workout.id], user);
  }
}

/** Workouts on this device that no user has claimed. */
export function unclaimedCount(
  savedWorkouts: readonly SavedWorkout[],
  pending: readonly { id: string; owner: string | null }[],
  openId: string | null
): number {
  return savedWorkouts.length + pending.filter((p) => !p.owner && p.id !== openId).length;
}

/**
 * Adds every unclaimed workout on this device to the user's account. A workout leaves the old place
 * only after it is in the outbox, and the outbox keeps it until the server confirms it.
 */
export async function importDeviceWorkouts(userId: string): Promise<void> {
  const unclaimed = usePendingStore.getState().pending.filter((p) => !p.owner);
  const moved = new Set(
    await claimPending(
      unclaimed.map((p) => p.id),
      userId
    )
  );
  try {
    for (const workout of useWorkoutStore.getState().savedWorkouts) {
      if (currentUserId() !== userId) return;
      // Only in memory is not safe enough to delete the original.
      if (!(await addToOutbox(workout, userId))) {
        throw new Error('This device could not prepare the workouts. They are still on this device.');
      }
      moved.add(workout.id);
      useWorkoutStore.getState().removeSavedWorkouts(new Set([workout.id]));
    }
  } finally {
    const training = useTrainingStore.getState();
    training.adoptDeviceBands(userId, moved);
    training.addWorkouts(useWorkoutStore.getState().savedWorkouts, null);
  }
}

/** Deletes a workout everywhere, wherever it is now. Rejects when it is not deleted. */
export async function deleteWorkout(id: string, userId: string): Promise<void> {
  const isPending = usePendingStore.getState().pending.some((p) => p.id === id);
  if (isPending) await deletePending(id);
  else await useHistoryStore.getState().remove(id);
  useTrainingStore.getState().removeWorkouts([id], userId);
  // Its summary would send it again after a reload.
  if (open()?.id === id) useWorkoutStore.getState().clearSaved();
}

function resume(): void {
  void useAccountStore.getState().check();
  void sendPending();
  void refreshCoachingTargets();
}

const tokensLoaded = () =>
  new Promise<void>((resolve) => {
    if (useAuthStore.getState().tokensLoaded) return resolve();
    const stop = useAuthStore.subscribe((s) => {
      if (!s.tokensLoaded) return;
      stop();
      resolve();
    });
  });

const hydrated = (store: {
  persist: {
    hasHydrated: () => boolean;
    onFinishHydration: (done: () => void) => () => void;
  };
}) =>
  store.persist.hasHydrated()
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        store.persist.onFinishHydration(() => resolve());
      });

/** Starts once for the life of the app. */
export async function startAccount(): Promise<void> {
  if (started) return;
  started = true;

  configurePending({
    canSend: () => useAccountStore.getState().live,
    beforeRetry: () => useAccountStore.getState().check(),
    onConfirmed(pending, owner) {
      useWorkoutStore.getState().markSaved(pending.id, 'account');
      useHistoryStore.getState().add(owner, pending.workout);
      const calculated = pending.workout.calculated;
      if (calculated && 'coached' in calculated && calculated.coached) {
        void refreshCoachingTargets(owner, true);
      }
    },
  });
  void useAuthStore.getState().hydrate();
  await Promise.all([
    ...[
      useAccountStore,
      useWorkoutStore,
      useTrainingStore,
      useAthleteStore,
      useWorkoutLibraryStore,
      useCoachingCache,
    ].map(
      hydrated
    ),
    tokensLoaded(),
    loadPending(),
  ]);
  ready = true;
  watchLibraryAccount();

  // The page closed while a workout was moving to the outbox, so it is in both places.
  const pendingIds = new Set(usePendingStore.getState().pending.map((p) => p.id));
  useWorkoutStore.getState().removeSavedWorkouts(pendingIds);

  const onChange = () => {
    reconcile();
    void sendPending();
    const user = currentUserId();
    const cachedUser = useCoachingCache.getState().userId;
    if (cachedUser && cachedUser !== user) clearCoachingCache();
    if (user && useAccountStore.getState().live) {
      void syncBands(user);
      void syncAccountDocuments(user);
      void refreshCoachingTargets(user);
    }
  };
  useAccountStore.subscribe((next, prev) => {
    if (next.live !== prev.live || next.checked !== prev.checked) onChange();
  });
  useAuthStore.subscribe((next, prev) => {
    const nextId = next.sessionUser?.userId ?? next.tokens?.sub ?? null;
    const prevId = prev.sessionUser?.userId ?? prev.tokens?.sub ?? null;
    if (nextId !== prevId) {
      resetDocumentSync();
      onChange();
    }
  });
  useWorkoutStore.subscribe((next, prev) => {
    if (prev.lastSavedSummary && !next.lastSavedSummary) void storeUnsaved();
  });
  AppState.addEventListener('change', (state) => {
    if (state === 'active') resume();
  });
  globalThis.window?.addEventListener?.('online', resume);

  onChange();
  await useAccountStore.getState().check();
}
