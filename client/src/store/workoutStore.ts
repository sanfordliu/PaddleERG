import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { create } from 'zustand';
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware';
import { getBleAdapter, getHrBleAdapter } from '@/src/ble/adapter';
import { parseFtmsNotification, bytesToHex } from '@/src/ble/ftms';
import {
  readRecording,
  readSavedWorkout,
  toSavedWorkout,
  trackRecording,
  type SavedWorkout,
  type SessionRecording,
  type WorkoutDetails,
} from '@/src/store/workoutRecord';
import type {
  BleDeviceInfo,
  ConnectionState,
  GattServiceInfo,
  LiveMetrics,
  NotificationEvent,
  WorkoutSample,
} from '@/src/ble/types';
import { currentUserId } from '@/src/store/authStore';
import {
  applyDeviceReading,
  elapsedFromStart,
  finishSession,
  idleSessionReset,
  isInProgress,
  pauseSession,
  resumeSession,
  sessionTotals,
  withSessionAveragePace,
  withWorkoutElapsed,
  type DeviceTotals,
  type WorkoutPhase,
  type WorkoutSummary,
} from '@/src/store/workoutSession';
import {
  advanceRun,
  countdownNumber,
  endStep,
  secondsToStepEnd,
  startRun,
  stepProgress,
  type IntervalRun,
} from '@/src/workouts/core/engine';
import type { StructuredWorkout } from '@/src/workouts/core/format';
import { HR_DROP_NOTICE } from '@/src/workouts/deviceReconnect';
import { workoutNeedsErg } from '@/src/workouts/startRequirement';
import { preferredLiveHeartRate } from '@/src/health/heartRatePriority';
import {
  beginWatchWorkoutIfAvailable,
  pauseWatchWorkout,
  resumeWatchWorkout,
} from '@/src/health/watchCompanion';

export type { WorkoutPhase, WorkoutSummary } from '@/src/store/workoutSession';

export interface NotificationLogEntry extends NotificationEvent {
  parsed: LiveMetrics | null;
  hex: string;
  receivedAt: number;
}

const SAMPLE_INTERVAL_MS = 1000;
const MAX_NOTIFICATION_LOG = 24;
/** Fast enough that step changes and countdown beeps land on time. */
const INTERVAL_TICK_MS = 100;
/** How far to run a distance or stroke estimate on from the last erg reading. */
const MAX_READING_AGE_SECONDS = 1.5;
const LEAD_IN_SECONDS = 3;

let workoutTimer: ReturnType<typeof setInterval> | null = null;
let leadInTimer: ReturnType<typeof setInterval> | null = null;
let lastReadingAt = 0;

function clearWorkoutTimer() {
  if (workoutTimer) {
    clearInterval(workoutTimer);
    workoutTimer = null;
  }
}

function clearLeadInTimer() {
  if (leadInTimer) {
    clearInterval(leadInTimer);
    leadInTimer = null;
  }
}

export interface LeadIn {
  workout: StructuredWorkout;
  secondsLeft: number;
}

interface WorkoutState {
  connection: ConnectionState;
  device: BleDeviceInfo | null;
  hrConnection: ConnectionState;
  hrDevice: BleDeviceInfo | null;
  /** Latest BPM from a dedicated HR strap; wins over Watch and FTMS-embedded HR. */
  hrBpm: number | null;
  /** Latest mirrored Apple Watch BPM. Used when no strap is live. */
  watchBpm: number | null;
  watchLive: boolean;
  error: string | null;
  /** Heart-rate link notice. Kept apart from `error` so an erg notice stays visible. */
  hrError: string | null;
  metrics: LiveMetrics;
  phase: WorkoutPhase;
  startedAt: number | null;
  samples: WorkoutSample[];
  /** Exact active time while paused or finished. */
  frozenElapsedMs: number | null;
  /** Last raw counters from the machine. Empty until the first reading after connecting. */
  lastDeviceTotals: DeviceTotals;
  /** Countdown before the first step of a structured workout. */
  leadIn: LeadIn | null;
  /** Progress through a structured workout, or null when paddling freely. */
  intervalRun: IntervalRun | null;
  /** 3, 2 or 1 just before the current step ends. */
  countdown: number | null;
  gattServices: GattServiceInfo[];
  notificationLog: NotificationLogEntry[];
  /** Real start time, pauses and heart rate source. `startedAt` above moves on resume. */
  recording: SessionRecording | null;
  lastSavedSummary: WorkoutSummary | SavedWorkout | null;
  /** True after Save; Resume is unavailable until Discard or a new workout. */
  sessionSaved: boolean;
  /**
   * Where the open saved workout is. `sending` until the server confirms it. Only `device` and
   * `account` may be shown as saved.
   */
  savedTo: 'device' | 'sending' | 'account' | null;
  /** The open saved workout is also kept outside this store, so a reload cannot lose it. */
  keptElsewhere: boolean;
  /** Cognito user ID of whoever recorded the open session, or null when signed out. */
  sessionOwner: string | null;
  /** Workouts saved on this device, because accounts were not available or not used. */
  savedWorkouts: SavedWorkout[];

  chooseFtmsDevice: () => Promise<void>;
  chooseHrDevice: () => Promise<void>;
  /** After page load or drop: keep trying last permitted ERG / HR devices. */
  beginAutoReconnect: () => void;
  disconnect: () => Promise<void>;
  disconnectHr: () => Promise<void>;
  startWorkout: () => void;
  /** Count down, then record a session that follows a structured workout. */
  startStructuredWorkout: (workout: StructuredWorkout) => void;
  cancelLeadIn: () => void;
  /** End step `index` now. Does nothing if that step has already ended. */
  endCurrentStep: (index: number) => void;
  /** Freeze elapsed time and keep recorded session data. Does not save or share. */
  pauseWorkout: () => void;
  /** Continue a paused or unsaved finished workout. */
  resumeWorkout: () => void;
  /** End the live session and open the summary without saving or sharing. */
  finishWorkout: () => void;
  /**
   * Turns the finished summary into a saved workout and returns it. For `sending`, the caller must
   * send it to the account.
   */
  saveWorkout: (details: WorkoutDetails, to?: 'device' | 'sending') => SavedWorkout | null;
  /** This workout is now waiting in the outbox, or the server confirmed it. */
  markSaved: (id: string, savedTo: 'sending' | 'account') => void;
  /** Forget device copies that are now kept somewhere else. */
  removeSavedWorkouts: (ids: ReadonlySet<string>) => void;
  /** Discard the live session after the user confirms. Keeps previously saved workouts. */
  discardWorkout: () => void;
  /** Leave a saved summary and return to idle without deleting saved workouts. */
  closeSavedSummary: () => void;
  /** Discard in-progress / finished session without sharing. */
  clearWorkout: () => void;
  clearSaved: () => void;
  clearError: () => void;
  clearHrError: () => void;
  clearNotificationLog: () => void;
  applyWatchHeartRate: (bpm: number) => void;
}

type Set = (
  partial: Partial<WorkoutState> | ((s: WorkoutState) => Partial<WorkoutState>)
) => void;
type Get = () => WorkoutState;

/** Applies interval progress, and finishes the session when the last step has ended. */
function intervalPatch(state: WorkoutState, next: IntervalRun, now: number): Partial<WorkoutState> {
  if (next.done) {
    clearWorkoutTimer();
    return {
      ...finishSession({ ...state, intervalRun: next }, now),
      intervalRun: next,
      countdown: null,
      sessionSaved: false,
      error: null,
    };
  }
  return { intervalRun: next, countdown: countdownFor(state, next, now) };
}

function countdownFor(state: WorkoutState, run: IntervalRun, now: number): number | null {
  const progress = stepProgress(run);
  if (!progress || state.phase !== 'active') return null;
  const { metrics } = state;
  let secondsLeft = secondsToStepEnd(progress, {
    paceSecondsPer500m: metrics.instantaneousPaceSecondsPer500m,
    strokeRateSpm: metrics.strokeRateSpm,
  });
  if (secondsLeft != null && progress.step.end.type !== 'time') {
    secondsLeft -= Math.min(MAX_READING_AGE_SECONDS, Math.max(0, now - lastReadingAt) / 1000);
  }
  const previous = state.intervalRun?.index === run.index ? state.countdown : null;
  return countdownNumber(secondsLeft, previous);
}

function advanceInterval(state: WorkoutState, now: number): Partial<WorkoutState> {
  const { intervalRun: run, phase } = state;
  if (phase !== 'active' || !run || run.done) return {};
  const next = advanceRun(run, sessionTotals(state, now), state.metrics.heartRateBpm);
  return intervalPatch(state, next, now);
}

function stepSeconds(run: IntervalRun): number {
  return Math.floor((run.last.elapsedMs - run.stepStart.elapsedMs) / 1000);
}

function startWorkoutTimer(set: Set, get: Get) {
  clearWorkoutTimer();
  const tick = () => {
    const state = get();
    const { phase, startedAt, intervalRun: run } = state;
    if (phase !== 'active' || startedAt == null) {
      clearWorkoutTimer();
      return;
    }
    const now = Date.now();
    const elapsedSeconds = elapsedFromStart(startedAt, now);
    const metrics = withSessionAveragePace({ ...state.metrics, elapsedSeconds }, phase);
    const patch = advanceInterval({ ...state, metrics }, now);
    const next = patch.intervalRun;
    // Every write is persisted and redraws the screen, so skip ticks that show nothing new.
    if (
      elapsedSeconds === state.metrics.elapsedSeconds &&
      run &&
      next &&
      next.index === run.index &&
      stepSeconds(next) === stepSeconds(run) &&
      patch.countdown === state.countdown
    ) {
      return;
    }
    set({ metrics, ...patch });
  };
  tick();
  const { intervalRun } = get();
  if (get().phase !== 'active') return;
  workoutTimer = setInterval(tick, intervalRun && !intervalRun.done ? INTERVAL_TICK_MS : 1000);
}

let stopWatchWorkout: (() => void) | null = null;

function stopWatchIfRunning() {
  stopWatchWorkout?.();
  stopWatchWorkout = null;
}

async function startWatchIfAvailable(set: Set, get: Get) {
  stopWatchIfRunning();
  const session = await beginWatchWorkoutIfAvailable((bpm) => {
    get().applyWatchHeartRate(bpm);
  });
  if (!session) return;
  stopWatchWorkout = session.stop;
  set({ watchLive: true });
}

function liveHrBpm(state: {
  hrConnection: ConnectionState;
  hrBpm: number | null;
  watchLive: boolean;
  watchBpm: number | null;
}): number | null {
  return preferredLiveHeartRate({
    strapConnected: state.hrConnection === 'connected',
    strapBpm: state.hrBpm,
    watchLive: state.watchLive,
    watchBpm: state.watchBpm,
  }).bpm;
}

function beginSession(set: Set, get: Get, workout: StructuredWorkout | null) {
  clearLeadInTimer();
  const state = get();
  const bpm = liveHrBpm(state);
  set({
    phase: 'active',
    startedAt: Date.now(),
    samples: [],
    frozenElapsedMs: null,
    leadIn: null,
    intervalRun: workout
      ? startRun(workout, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 })
      : null,
    countdown: null,
    metrics: {
      elapsedSeconds: 0,
      ...(bpm != null ? { heartRateBpm: bpm } : {}),
    },
    lastSavedSummary: null,
    sessionSaved: false,
    savedTo: null,
    keptElsewhere: false,
    sessionOwner: currentUserId(),
    error: null,
  });
  startWorkoutTimer(set, get);
  void startWatchIfAvailable(set, get);
}

function clearConnectionHandler() {
  getBleAdapter().setConnectionLostHandler(null);
}

function clearHrConnectionHandler() {
  getHrBleAdapter().setConnectionLostHandler(null);
}

function metricsWithHr(
  base: LiveMetrics,
  state: {
    hrConnection: ConnectionState;
    hrBpm: number | null;
    watchLive: boolean;
    watchBpm: number | null;
  }
): LiveMetrics {
  const bpm = liveHrBpm(state);
  if (bpm != null && (state.hrConnection === 'connected' || state.watchLive)) {
    return { ...base, heartRateBpm: bpm };
  }
  return base;
}

function withSample(state: WorkoutState, metrics: LiveMetrics, now: number): WorkoutSample[] {
  const { phase, samples } = state;
  const last = samples[samples.length - 1];
  if (phase !== 'active' || (last && now - last.t < SAMPLE_INTERVAL_MS)) return samples;
  return [...samples, { t: now, metrics: { ...metrics } }];
}

function finishActiveWorkout(get: Get): Partial<WorkoutState> {
  const now = Date.now();
  const state = get();
  const patch = advanceInterval(state, now);
  if (patch.phase === 'finished') return patch;
  const finished = finishSession({ ...state, ...patch }, now);
  if (!finished) return {};
  clearWorkoutTimer();
  return { ...patch, ...finished, countdown: null };
}

function pauseActiveWorkout(get: Get): Partial<WorkoutState> {
  const now = Date.now();
  const state = get();
  const patch = advanceInterval(state, now);
  if (patch.phase === 'finished') return patch;
  const paused = pauseSession(state, now);
  if (!paused) return {};
  clearWorkoutTimer();
  return { ...patch, ...paused, countdown: null };
}

function beginErgAutoReconnectInternal(set: Set, get: Get) {
  const adapter = getBleAdapter();
  if (!adapter.hasLiveDevice()) {
    const remembered = adapter.getRememberedDeviceInfo();
    set({
      connection: 'disconnected',
      device: remembered,
      error: remembered
        ? `Previously connected to ${remembered.name || 'your Whipr'}. Tap Connect ERG to choose it again (browsers cannot reconnect after a refresh).`
        : null,
    });
    return;
  }

  const remembered = adapter.getRememberedDeviceInfo() ?? get().device;
  set({
    connection: 'reconnecting',
    device: remembered,
  });

  adapter.startAutoReconnect((device) => {
    void afterConnected(set, get, device).catch((e) => {
      const message = e instanceof Error ? e.message : String(e);
      set({
        connection: 'reconnecting',
        error: message,
        device: adapter.getRememberedDeviceInfo() ?? device,
      });
      beginErgAutoReconnectInternal(set, get);
    });
  });
}

function beginHrAutoReconnectInternal(set: Set, get: Get) {
  const adapter = getHrBleAdapter();
  if (!adapter.hasLiveDevice()) {
    const remembered = adapter.getRememberedDeviceInfo();
    set({
      hrConnection: 'disconnected',
      hrDevice: remembered,
      hrBpm: null,
      hrError: remembered
        ? `Previously connected to ${remembered.name || 'your HR monitor'}. Tap Connect HR to choose it again (browsers cannot reconnect after a refresh).`
        : get().hrError,
    });
    return;
  }

  const remembered = adapter.getRememberedDeviceInfo() ?? get().hrDevice;
  set({
    hrConnection: 'reconnecting',
    hrDevice: remembered,
  });

  adapter.startAutoReconnect((device) => {
    void afterHrConnected(set, get, device).catch((e) => {
      const message = e instanceof Error ? e.message : String(e);
      set({
        hrConnection: 'reconnecting',
        hrError: message,
        hrDevice: adapter.getRememberedDeviceInfo() ?? device,
      });
      beginHrAutoReconnectInternal(set, get);
    });
  });
}

function onConnectionLost(set: Set, get: Get) {
  clearConnectionHandler();
  const state = get();
  if (state.connection === 'disconnected' && !state.device) return;

  const remembered = getBleAdapter().getRememberedDeviceInfo() ?? state.device;
  const wasInProgress = isInProgress(state.phase);
  clearLeadInTimer();
  const pausePatch = pauseActiveWorkout(get);
  set({
    connection: 'reconnecting',
    device: remembered,
    lastDeviceTotals: {},
    leadIn: null,
    error: wasInProgress && pausePatch.phase !== 'finished'
      ? workoutNeedsErg(state.intervalRun?.workout ?? null)
        ? 'ERG disconnected. Reconnect to resume, or Finish for the summary.'
        : 'ERG disconnected. Resume to keep going, or Finish for the summary.'
      : null,
    gattServices: [],
    ...pausePatch,
  });
  beginErgAutoReconnectInternal(set, get);
}

function onHrConnectionLost(set: Set, get: Get) {
  clearHrConnectionHandler();
  const state = get();
  if (state.hrConnection === 'disconnected' && !state.hrDevice) return;

  const remembered = getHrBleAdapter().getRememberedDeviceInfo() ?? state.hrDevice;
  const next = { ...state.metrics };
  if (state.hrBpm != null && next.heartRateBpm === state.hrBpm) {
    if (state.watchLive && state.watchBpm != null) next.heartRateBpm = state.watchBpm;
    else delete next.heartRateBpm;
  }
  set({
    hrConnection: 'reconnecting',
    hrDevice: remembered,
    hrBpm: null,
    metrics: next,
    hrError: HR_DROP_NOTICE,
  });
  beginHrAutoReconnectInternal(set, get);
}

async function afterConnected(set: Set, get: Get, device: BleDeviceInfo) {
  const adapter = getBleAdapter();
  adapter.stopAutoReconnect();
  set({ connection: 'connecting', error: null, device });

  let services: GattServiceInfo[] = [];
  try {
    services = await adapter.discover();
  } catch {
    // Discover is debug-only; connect can still proceed.
  }
  set({ gattServices: services, notificationLog: [], lastDeviceTotals: {} });

  await adapter.startNotifications((event) => {
    const parsed = parseFtmsNotification(event.characteristicUuid, event.value);
    const hex = event.hex ?? bytesToHex(event.value);
    const receivedAt = event.receivedAt ?? Date.now();
    const now = Date.now();
    if (parsed) lastReadingAt = now;
    set((state) => {
      const entry: NotificationLogEntry = { ...event, parsed, hex, receivedAt };
      const notificationLog = [entry, ...state.notificationLog].slice(0, MAX_NOTIFICATION_LOG);
      if (!parsed) return { notificationLog };

      const applied = applyDeviceReading(
        state.metrics,
        parsed,
        state.lastDeviceTotals,
        state.phase
      );
      const withHr = metricsWithHr(applied.metrics, state);
      const metrics = withSessionAveragePace(
        withWorkoutElapsed(
          withHr,
          state.phase,
          state.startedAt,
          now,
          state.metrics.elapsedSeconds
        ),
        state.phase
      );
      const samples = withSample(state, metrics, now);
      return {
        metrics,
        samples,
        lastDeviceTotals: applied.lastDevice,
        notificationLog,
        ...advanceInterval({ ...state, metrics, samples }, now),
      };
    });
  });

  adapter.setConnectionLostHandler(() => onConnectionLost(set, get));
  const { phase } = get();
  set({
    connection: 'connected',
    device,
    error:
      phase === 'paused'
        ? 'ERG reconnected. Resume or Finish for the summary.'
        : null,
  });
}

async function afterHrConnected(set: Set, get: Get, device: BleDeviceInfo) {
  const adapter = getHrBleAdapter();
  adapter.stopAutoReconnect();
  set({ hrConnection: 'connecting', hrDevice: device, hrError: null });

  await adapter.startNotifications((bpm) => {
    const now = Date.now();
    set((state) => {
      const metrics = withWorkoutElapsed(
        { ...state.metrics, heartRateBpm: bpm },
        state.phase,
        state.startedAt,
        now,
        state.metrics.elapsedSeconds
      );
      const samples = withSample(state, metrics, now);
      return {
        hrBpm: bpm,
        metrics,
        samples,
        hrConnection: 'connected' as const,
        ...advanceInterval({ ...state, metrics, samples }, now),
      };
    });
  });

  adapter.setConnectionLostHandler(() => onHrConnectionLost(set, get));
  set({ hrConnection: 'connected', hrDevice: device, hrError: null });
}

function mapConnectError(e: unknown): string | null {
  const message = e instanceof Error ? e.message : String(e);
  const name = e && typeof e === 'object' && 'name' in e ? String((e as { name: string }).name) : '';
  if (name === 'NotFoundError' || /^User cancelled/i.test(message)) return null;
  return message;
}

/**
 * A reload drops the erg link, so a session that was running comes back paused
 * at the last recorded second instead of counting the time the page was gone.
 */
function pauseAfterRehydrate() {
  const { phase, intervalRun, metrics } = useWorkoutStore.getState();
  if (phase !== 'active') return;
  useWorkoutStore.setState({
    phase: 'paused',
    frozenElapsedMs: Math.max(
      (metrics.elapsedSeconds ?? 0) * 1000,
      intervalRun?.last.elapsedMs ?? 0
    ),
    error: workoutNeedsErg(intervalRun?.workout ?? null)
      ? 'Workout paused because the page reloaded. Connect your ERG to resume.'
      : 'Workout paused because the page reloaded.',
  });
}

/** True while the browser refuses to store workouts, normally because its storage is full. */
export const useDeviceStorageStore = create<{ failing: boolean }>(() => ({ failing: false }));

/**
 * True while copying a change from another tab, which has stored it. Storing it here too would
 * replace that tab's open session with the older one of this tab.
 */
let mirroring = false;

/** A failed write is otherwise silent, and the workout is gone after a reload. */
const reportingStorage: StateStorage = {
  getItem: (name) => AsyncStorage.getItem(name),
  removeItem: (name) => AsyncStorage.removeItem(name),
  async setItem(name, value) {
    if (mirroring) return;
    let failing = false;
    try {
      await AsyncStorage.setItem(name, value);
    } catch {
      failing = true;
    }
    if (useDeviceStorageStore.getState().failing !== failing) {
      useDeviceStorageStore.setState({ failing });
    }
  },
};

/** Another tab would otherwise go on offering, and store again, workouts that were moved. */
const removals =
  Platform.OS === 'web' && typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('paddleerg-removed-workouts')
    : null;

export const useWorkoutStore = create<WorkoutState>()(
  persist(
    (set, get) => ({
      connection: 'disconnected',
      device: null,
      hrConnection: 'disconnected',
      hrDevice: null,
      hrBpm: null,
      watchBpm: null,
      watchLive: false,
      error: null,
      hrError: null,
      metrics: {},
      phase: 'idle',
      startedAt: null,
      samples: [],
      frozenElapsedMs: null,
      lastDeviceTotals: {},
      leadIn: null,
      intervalRun: null,
      countdown: null,
      gattServices: [],
      notificationLog: [],
      recording: null,
      lastSavedSummary: null,
      sessionSaved: false,
      savedTo: null,
      keptElsewhere: false,
      sessionOwner: null,
      savedWorkouts: [],

      async chooseFtmsDevice() {
        const adapter = getBleAdapter();
        adapter.stopAutoReconnect();
        if (!adapter.isAvailable()) {
          set({
            error:
              'Bluetooth is not available. On Mac use Chrome or Edge. On iPhone or iPad, use the native app.',
          });
          return;
        }
        try {
          set({ connection: 'connecting', error: null });
          const device = await adapter.requestFtmsDevice();
          await afterConnected(set, get, device);
        } catch (e) {
          clearConnectionHandler();
          if (adapter.hasLiveDevice()) {
            set({
              connection: 'reconnecting',
              error: mapConnectError(e),
              device: adapter.getRememberedDeviceInfo(),
            });
            beginErgAutoReconnectInternal(set, get);
          } else {
            set({
              connection: 'disconnected',
              error: mapConnectError(e),
              device: adapter.getRememberedDeviceInfo(),
            });
          }
        }
      },

      async chooseHrDevice() {
        const adapter = getHrBleAdapter();
        adapter.stopAutoReconnect();
        if (!adapter.isAvailable()) {
          set({
            hrError:
              'Bluetooth is not available. On Mac use Chrome or Edge. On iPhone or iPad, use the native app.',
          });
          return;
        }
        try {
          set({ hrConnection: 'connecting', hrError: null });
          const device = await adapter.requestHeartRateDevice();
          await afterHrConnected(set, get, device);
        } catch (e) {
          clearHrConnectionHandler();
          if (adapter.hasLiveDevice()) {
            set({
              hrConnection: 'reconnecting',
              hrError: mapConnectError(e),
              hrDevice: adapter.getRememberedDeviceInfo(),
            });
            beginHrAutoReconnectInternal(set, get);
          } else {
            set({
              hrConnection: 'disconnected',
              hrDevice: adapter.getRememberedDeviceInfo(),
              hrBpm: null,
              hrError: mapConnectError(e),
            });
          }
        }
      },

      beginAutoReconnect() {
        const { connection, hrConnection } = get();

        if (connection !== 'connected' && connection !== 'connecting') {
          if (!getBleAdapter().hasLiveDevice()) {
            const remembered = getBleAdapter().getRememberedDeviceInfo();
            if (remembered && connection === 'disconnected') {
              set({ device: remembered });
            }
          } else {
            beginErgAutoReconnectInternal(set, get);
          }
        }

        if (hrConnection !== 'connected' && hrConnection !== 'connecting') {
          if (!getHrBleAdapter().hasLiveDevice()) {
            const remembered = getHrBleAdapter().getRememberedDeviceInfo();
            if (remembered && hrConnection === 'disconnected') {
              set({ hrDevice: remembered });
            }
          } else {
            beginHrAutoReconnectInternal(set, get);
          }
        }
      },

      async disconnect() {
        clearConnectionHandler();
        clearWorkoutTimer();
        clearLeadInTimer();
        getBleAdapter().stopAutoReconnect();
        try {
          await getBleAdapter().disconnect();
        } catch {}
        const state = get();
        set({
          connection: 'disconnected',
          device: null,
          gattServices: [],
          notificationLog: [],
          lastDeviceTotals: {},
          leadIn: null,
          ...idleSessionReset(liveHrBpm(state)),
        });
      },

      async disconnectHr() {
        clearHrConnectionHandler();
        getHrBleAdapter().stopAutoReconnect();
        try {
          await getHrBleAdapter().disconnect();
        } catch {}
        const { metrics, hrBpm } = get();
        const next = { ...metrics };
        if (hrBpm != null && next.heartRateBpm === hrBpm) {
          const { watchLive, watchBpm } = get();
          if (watchLive && watchBpm != null) next.heartRateBpm = watchBpm;
          else delete next.heartRateBpm;
        }
        set({
          hrConnection: 'disconnected',
          hrDevice: null,
          hrBpm: null,
          metrics: next,
          hrError: null,
        });
      },

      startWorkout() {
        beginSession(set, get, null);
      },

      startStructuredWorkout(workout) {
        if (get().phase !== 'idle') return;
        clearLeadInTimer();
        const endsAt = Date.now() + LEAD_IN_SECONDS * 1000;
        set({ leadIn: { workout, secondsLeft: LEAD_IN_SECONDS }, error: null });
        void startWatchIfAvailable(set, get);
        leadInTimer = setInterval(() => {
          const { leadIn } = get();
          if (!leadIn) {
            clearLeadInTimer();
            return;
          }
          const secondsLeft = Math.ceil((endsAt - Date.now()) / 1000);
          if (secondsLeft <= 0) beginSession(set, get, workout);
          else if (secondsLeft !== leadIn.secondsLeft) set({ leadIn: { workout, secondsLeft } });
        }, INTERVAL_TICK_MS);
      },

      cancelLeadIn() {
        clearLeadInTimer();
        stopWatchIfRunning();
        set({ leadIn: null, watchLive: false, watchBpm: null });
      },

      endCurrentStep(index) {
        const now = Date.now();
        set((state) => {
          if (!isInProgress(state.phase) || !state.intervalRun) return {};
          const current = { ...state, ...advanceInterval(state, now) };
          if (!isInProgress(current.phase) || !current.intervalRun) return current;
          return intervalPatch(current, endStep(current.intervalRun, index), now);
        });
      },

      pauseWorkout() {
        const patch = pauseActiveWorkout(get);
        if (!patch.phase) return;
        set({ ...patch, error: null });
        void pauseWatchWorkout();
      },

      resumeWorkout() {
        if (get().sessionSaved) return;
        if (get().connection !== 'connected' && workoutNeedsErg(get().intervalRun?.workout ?? null)) {
          return;
        }
        const resumed = resumeSession(get());
        if (!resumed) return;
        set({ ...resumed, lastSavedSummary: null, error: null });
        startWorkoutTimer(set, get);
        void resumeWatchWorkout();
      },

      finishWorkout() {
        const finished = finishActiveWorkout(get);
        if (finished.phase !== 'finished') return;
        set({ ...finished, sessionSaved: false, error: null });
        stopWatchIfRunning();
        set({ watchLive: false });
      },

      saveWorkout(details, to = 'device') {
        const { phase, lastSavedSummary, sessionSaved, savedWorkouts, recording } = get();
        if (phase !== 'finished' || !lastSavedSummary || sessionSaved) return null;
        const saved = toSavedWorkout(lastSavedSummary, recording, details);
        set({
          sessionSaved: true,
          savedTo: to,
          lastSavedSummary: saved,
          ...(to === 'device' && { savedWorkouts: [...savedWorkouts, saved] }),
        });
        return saved;
      },

      markSaved(id, savedTo) {
        const { lastSavedSummary: open } = get();
        if (open && 'id' in open && open.id === id) set({ savedTo, keptElsewhere: true });
      },

      removeSavedWorkouts(ids) {
        const { savedWorkouts } = get();
        const kept = savedWorkouts.filter((w) => !ids.has(w.id));
        if (kept.length === savedWorkouts.length) return;
        set({ savedWorkouts: kept });
        removals?.postMessage([...ids]);
      },

      discardWorkout() {
        clearWorkoutTimer();
        stopWatchIfRunning();
        const state = get();
        set({ ...idleSessionReset(liveHrBpm(state)), watchLive: false, watchBpm: null });
      },

      closeSavedSummary() {
        if (!get().sessionSaved) return;
        clearWorkoutTimer();
        stopWatchIfRunning();
        const state = get();
        set({ ...idleSessionReset(liveHrBpm(state)), watchLive: false, watchBpm: null });
      },

      clearWorkout() {
        get().discardWorkout();
      },

      clearSaved() {
        get().closeSavedSummary();
        if (get().phase !== 'idle') get().discardWorkout();
      },

      clearError() {
        set({ error: null });
      },

      clearHrError() {
        set({ hrError: null });
      },

      clearNotificationLog() {
        set({ notificationLog: [] });
      },

      applyWatchHeartRate(bpm) {
        const now = Date.now();
        set((state) => {
          const metrics = withWorkoutElapsed(
            metricsWithHr({ ...state.metrics }, { ...state, watchLive: true, watchBpm: bpm }),
            state.phase,
            state.startedAt,
            now,
            state.metrics.elapsedSeconds
          );
          const samples = withSample(state, metrics, now);
          return {
            watchBpm: bpm,
            watchLive: true,
            metrics,
            samples,
            ...advanceInterval({ ...state, metrics, samples, watchBpm: bpm, watchLive: true }, now),
          };
        });
      },
    }),
    {
      name: 'paddleerg-workout',
      storage: createJSONStorage(() => reportingStorage),
      partialize: (s) => {
        // A saved workout too long for this storage is safe elsewhere. Store an ended session, or a
        // reload would bring back the one from before Save.
        const ended = s.keptElsewhere && useDeviceStorageStore.getState().failing;
        const open = ended ? { ...s, ...idleSessionReset(null) } : s;
        return {
          phase: open.phase,
          startedAt: open.startedAt,
          // The summary already holds them, and twice would halve the longest session that fits.
          samples: open.phase === 'finished' && open.lastSavedSummary ? [] : open.samples,
          metrics: open.metrics,
          frozenElapsedMs: open.frozenElapsedMs,
          intervalRun: open.intervalRun,
          lastSavedSummary: open.lastSavedSummary,
          sessionSaved: open.sessionSaved,
          savedTo: open.savedTo,
          sessionOwner: open.sessionOwner,
          savedWorkouts: open.savedWorkouts,
          recording: open.recording,
        };
      },
      merge: (persisted, current) => {
        const p = persisted as Partial<WorkoutState> | undefined;
        if (!p) return current;
        return {
          ...current,
          phase: p.phase ?? current.phase,
          startedAt: p.startedAt ?? current.startedAt,
          samples:
            p.phase === 'finished' && !p.samples?.length && p.lastSavedSummary
              ? p.lastSavedSummary.samples
              : Array.isArray(p.samples)
                ? p.samples
                : current.samples,
          metrics: p.metrics ?? current.metrics,
          frozenElapsedMs: p.frozenElapsedMs ?? current.frozenElapsedMs,
          intervalRun: p.intervalRun ?? current.intervalRun,
          lastSavedSummary: p.lastSavedSummary !== undefined ? p.lastSavedSummary : current.lastSavedSummary,
          recording: readRecording(p),
          sessionSaved: p.sessionSaved ?? current.sessionSaved,
          // Workouts saved before accounts existed are only on the device.
          savedTo: p.savedTo ?? (p.sessionSaved ? 'device' : null),
          sessionOwner: p.sessionOwner ?? null,
          savedWorkouts: Array.isArray(p.savedWorkouts)
            ? p.savedWorkouts.map(readSavedWorkout)
            : current.savedWorkouts,
        };
      },
      onRehydrateStorage: () => (_state, error) => {
        if (error) return;
        // Defer so the store binding is complete before reading it.
        Promise.resolve().then(() => pauseAfterRehydrate());
      },
    }
  )
);

if (removals) {
  removals.onmessage = ({ data }: MessageEvent<string[]>) => {
    const ids = new Set(data);
    mirroring = true;
    try {
      useWorkoutStore.setState((s) => ({
        savedWorkouts: s.savedWorkouts.filter((w) => !ids.has(w.id)),
      }));
    } finally {
      mirroring = false;
    }
  };
}

useWorkoutStore.subscribe((next, prev) => {
  const recording = trackRecording(prev, next);
  if (recording !== next.recording) useWorkoutStore.setState({ recording });
});
