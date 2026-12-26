import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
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
import {
  applyCumulativeDeviceMetrics,
  elapsedFromStart,
  finishSession,
  idleSessionReset,
  isInProgress,
  pauseSession,
  resumeSession,
  withWorkoutElapsed,
  type DeviceTotals,
  type WorkoutPhase,
  type WorkoutSummary,
} from '@/src/store/workoutSession';

export type { WorkoutPhase, WorkoutSummary } from '@/src/store/workoutSession';

export interface NotificationLogEntry extends NotificationEvent {
  parsed: LiveMetrics | null;
  hex: string;
  receivedAt: number;
}

const SAMPLE_INTERVAL_MS = 1000;
const MAX_NOTIFICATION_LOG = 24;

let workoutTimer: ReturnType<typeof setInterval> | null = null;

function clearWorkoutTimer() {
  if (workoutTimer) {
    clearInterval(workoutTimer);
    workoutTimer = null;
  }
}

interface WorkoutState {
  connection: ConnectionState;
  device: BleDeviceInfo | null;
  hrConnection: ConnectionState;
  hrDevice: BleDeviceInfo | null;
  /** Latest BPM from a dedicated HR strap; wins over FTMS-embedded HR. */
  hrBpm: number | null;
  error: string | null;
  metrics: LiveMetrics;
  phase: WorkoutPhase;
  startedAt: number | null;
  samples: WorkoutSample[];
  /** Offset so distance/strokes/kcal keep climbing across ERG resets. */
  cumulativeOffsets: DeviceTotals;
  /** Last raw absolute counters from the machine (before offsets). */
  lastDeviceTotals: DeviceTotals;
  gattServices: GattServiceInfo[];
  notificationLog: NotificationLogEntry[];
  /** Real start time, pauses and heart rate source. `startedAt` above moves on resume. */
  recording: SessionRecording | null;
  lastSavedSummary: WorkoutSummary | SavedWorkout | null;
  /** True after Save; Resume is unavailable until Discard or a new workout. */
  sessionSaved: boolean;
  /** Device-local workouts stored by Save for a later history feature. */
  savedWorkouts: SavedWorkout[];

  chooseFtmsDevice: () => Promise<void>;
  chooseHrDevice: () => Promise<void>;
  /** After page load or drop: keep trying last permitted ERG / HR devices. */
  beginAutoReconnect: () => void;
  disconnect: () => Promise<void>;
  disconnectHr: () => Promise<void>;
  startWorkout: () => void;
  /** Freeze elapsed time and keep recorded session data. Does not save or share. */
  pauseWorkout: () => void;
  /** Continue a paused or unsaved finished workout. */
  resumeWorkout: () => void;
  /** End the live session and open the summary without saving or sharing. */
  finishWorkout: () => void;
  /** Persist the finished summary on this device. */
  saveWorkout: (details: WorkoutDetails) => void;
  /** Discard the live session after the user confirms. Keeps previously saved workouts. */
  discardWorkout: () => void;
  /** Leave a saved summary and return to idle without deleting saved workouts. */
  closeSavedSummary: () => void;
  /** Discard in-progress / finished session without sharing. */
  clearWorkout: () => void;
  clearSaved: () => void;
  clearError: () => void;
  clearNotificationLog: () => void;
}

type Set = (
  partial: Partial<WorkoutState> | ((s: WorkoutState) => Partial<WorkoutState>)
) => void;
type Get = () => WorkoutState;

function startWorkoutTimer(set: Set, get: Get) {
  clearWorkoutTimer();
  const tick = () => {
    const { phase, startedAt } = get();
    if (phase !== 'active' || startedAt == null) {
      clearWorkoutTimer();
      return;
    }
    const elapsedSeconds = elapsedFromStart(startedAt);
    set((state) => ({
      metrics: { ...state.metrics, elapsedSeconds },
    }));
  };
  tick();
  workoutTimer = setInterval(tick, 1000);
}

function clearConnectionHandler() {
  getBleAdapter().setConnectionLostHandler(null);
}

function clearHrConnectionHandler() {
  getHrBleAdapter().setConnectionLostHandler(null);
}

function metricsWithHr(base: LiveMetrics, hrBpm: number | null, hrConnected: boolean): LiveMetrics {
  if (hrConnected && hrBpm != null) return { ...base, heartRateBpm: hrBpm };
  return base;
}

function finishActiveWorkout(get: Get): Partial<WorkoutState> {
  const finished = finishSession(get());
  if (!finished) return {};
  clearWorkoutTimer();
  return finished;
}

function pauseActiveWorkout(get: Get): Partial<WorkoutState> {
  const paused = pauseSession(get());
  if (!paused) return {};
  clearWorkoutTimer();
  return paused;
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
    error: null,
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
      error: remembered
        ? `Previously connected to ${remembered.name || 'your HR monitor'}. Tap Connect HR to choose it again (browsers cannot reconnect after a refresh).`
        : get().error,
    });
    return;
  }

  const remembered = adapter.getRememberedDeviceInfo() ?? get().hrDevice;
  set({
    hrConnection: 'reconnecting',
    hrDevice: remembered,
    error: null,
  });

  adapter.startAutoReconnect((device) => {
    void afterHrConnected(set, get, device).catch((e) => {
      const message = e instanceof Error ? e.message : String(e);
      set({
        hrConnection: 'reconnecting',
        error: message,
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
  const pausePatch = pauseActiveWorkout(get);
  set({
    connection: 'reconnecting',
    device: remembered,
    error: wasInProgress
      ? 'ERG disconnected. Reconnect to resume, Finish for the summary, or Discard to reset.'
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
    delete next.heartRateBpm;
  }
  set({
    hrConnection: 'reconnecting',
    hrDevice: remembered,
    hrBpm: null,
    metrics: next,
    error: null,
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
  set({ gattServices: services, notificationLog: [] });

  await adapter.startNotifications((event) => {
    const parsed = parseFtmsNotification(event.characteristicUuid, event.value);
    const hex = event.hex ?? bytesToHex(event.value);
    const receivedAt = event.receivedAt ?? Date.now();
    set((state) => {
      let devicePatch = parsed;
      let cumulativeOffsets = state.cumulativeOffsets;
      let lastDeviceTotals = state.lastDeviceTotals;
      if (parsed && isInProgress(state.phase)) {
        const applied = applyCumulativeDeviceMetrics(parsed, {
          offsets: state.cumulativeOffsets,
          lastDevice: state.lastDeviceTotals,
        });
        devicePatch = applied.metrics;
        cumulativeOffsets = applied.cumulative.offsets;
        lastDeviceTotals = applied.cumulative.lastDevice;
      }
      const merged = devicePatch ? { ...state.metrics, ...devicePatch } : state.metrics;
      const withHr = metricsWithHr(
        merged,
        state.hrBpm,
        state.hrConnection === 'connected'
      );
      const metrics = withWorkoutElapsed(
        withHr,
        state.phase,
        state.startedAt,
        Date.now(),
        state.metrics.elapsedSeconds
      );
      let samples = state.samples;
      if (state.phase === 'active' && parsed) {
        const last = samples[samples.length - 1];
        const now = Date.now();
        if (!last || now - last.t >= SAMPLE_INTERVAL_MS) {
          samples = [...samples, { t: now, metrics: { ...metrics } }];
        }
      }
      const entry: NotificationLogEntry = { ...event, parsed, hex, receivedAt };
      return {
        metrics,
        samples,
        cumulativeOffsets,
        lastDeviceTotals,
        notificationLog: [entry, ...state.notificationLog].slice(0, MAX_NOTIFICATION_LOG),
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
        ? 'ERG reconnected. Resume, Finish for the summary, or Discard to reset.'
        : null,
  });
}

async function afterHrConnected(set: Set, get: Get, device: BleDeviceInfo) {
  const adapter = getHrBleAdapter();
  adapter.stopAutoReconnect();
  set({ hrConnection: 'connecting', hrDevice: device, error: null });

  await adapter.startNotifications((bpm) => {
    set((state) => {
      const metrics = withWorkoutElapsed(
        { ...state.metrics, heartRateBpm: bpm },
        state.phase,
        state.startedAt,
        Date.now(),
        state.metrics.elapsedSeconds
      );
      let samples = state.samples;
      if (state.phase === 'active') {
        const last = samples[samples.length - 1];
        const now = Date.now();
        if (!last || now - last.t >= SAMPLE_INTERVAL_MS) {
          samples = [...samples, { t: now, metrics: { ...metrics } }];
        }
      }
      return { hrBpm: bpm, metrics, samples, hrConnection: 'connected' as const };
    });
  });

  adapter.setConnectionLostHandler(() => onHrConnectionLost(set, get));
  set({ hrConnection: 'connected', hrDevice: device, error: null });
}

function mapConnectError(e: unknown): string | null {
  const message = e instanceof Error ? e.message : String(e);
  const name = e && typeof e === 'object' && 'name' in e ? String((e as { name: string }).name) : '';
  if (name === 'NotFoundError' || /^User cancelled/i.test(message)) return null;
  return message;
}

function restartTimerAfterRehydrate() {
  const state = useWorkoutStore.getState();
  if (state.phase !== 'active' || state.startedAt == null) return;
  const elapsedSeconds = elapsedFromStart(state.startedAt);
  useWorkoutStore.setState({
    metrics: { ...state.metrics, elapsedSeconds },
  });
  startWorkoutTimer(
    (partial) => {
      useWorkoutStore.setState(
        typeof partial === 'function' ? partial(useWorkoutStore.getState()) : partial
      );
    },
    () => useWorkoutStore.getState()
  );
}

export const useWorkoutStore = create<WorkoutState>()(
  persist(
    (set, get) => ({
      connection: 'disconnected',
      device: null,
      hrConnection: 'disconnected',
      hrDevice: null,
      hrBpm: null,
      error: null,
      metrics: {},
      phase: 'idle',
      startedAt: null,
      samples: [],
      cumulativeOffsets: {},
      lastDeviceTotals: {},
      gattServices: [],
      notificationLog: [],
      recording: null,
      lastSavedSummary: null,
      sessionSaved: false,
      savedWorkouts: [],

      async chooseFtmsDevice() {
        const adapter = getBleAdapter();
        adapter.stopAutoReconnect();
        if (!adapter.isAvailable()) {
          set({
            error:
              'Bluetooth not available. On Mac use Chrome or Edge. On iOS/Android a native build is required.',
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
            error:
              'Bluetooth not available. On Mac use Chrome or Edge. On iOS/Android a native build is required.',
          });
          return;
        }
        try {
          set({ hrConnection: 'connecting', error: null });
          const device = await adapter.requestHeartRateDevice();
          await afterHrConnected(set, get, device);
        } catch (e) {
          clearHrConnectionHandler();
          if (adapter.hasLiveDevice()) {
            set({
              hrConnection: 'reconnecting',
              error: mapConnectError(e),
              hrDevice: adapter.getRememberedDeviceInfo(),
            });
            beginHrAutoReconnectInternal(set, get);
          } else {
            set({
              hrConnection: 'disconnected',
              hrDevice: adapter.getRememberedDeviceInfo(),
              hrBpm: null,
              error: mapConnectError(e),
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
        getBleAdapter().stopAutoReconnect();
        try {
          await getBleAdapter().disconnect();
        } catch {}
        const { hrConnection, hrBpm } = get();
        set({
          connection: 'disconnected',
          device: null,
          gattServices: [],
          notificationLog: [],
          ...idleSessionReset(hrConnection === 'connected' ? hrBpm : null),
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
          delete next.heartRateBpm;
        }
        set({
          hrConnection: 'disconnected',
          hrDevice: null,
          hrBpm: null,
          metrics: next,
          error: null,
        });
      },

      startWorkout() {
        const { hrConnection, hrBpm } = get();
        const startedAt = Date.now();
        set({
          phase: 'active',
          startedAt,
          samples: [],
          cumulativeOffsets: {},
          lastDeviceTotals: {},
          metrics: {
            elapsedSeconds: 0,
            ...(hrConnection === 'connected' && hrBpm != null ? { heartRateBpm: hrBpm } : {}),
          },
          lastSavedSummary: null,
          sessionSaved: false,
          error: null,
        });
        startWorkoutTimer(set, get);
      },

      pauseWorkout() {
        const patch = pauseActiveWorkout(get);
        if (patch.phase !== 'paused') return;
        set({ ...patch, error: null });
      },

      resumeWorkout() {
        if (get().sessionSaved) return;
        const resumed = resumeSession(get());
        if (!resumed) return;
        set({ ...resumed, lastSavedSummary: null, error: null });
        startWorkoutTimer(set, get);
      },

      finishWorkout() {
        const finished = finishActiveWorkout(get);
        if (finished.phase !== 'finished') return;
        set({ ...finished, sessionSaved: false, error: null });
      },

      saveWorkout(details) {
        const { phase, lastSavedSummary, sessionSaved, savedWorkouts, recording } = get();
        if (phase !== 'finished' || !lastSavedSummary || sessionSaved) return;
        const saved = toSavedWorkout(lastSavedSummary, recording, details);
        set({
          sessionSaved: true,
          lastSavedSummary: saved,
          savedWorkouts: [...savedWorkouts, saved],
        });
      },

      discardWorkout() {
        clearWorkoutTimer();
        const { hrConnection, hrBpm } = get();
        set(idleSessionReset(hrConnection === 'connected' ? hrBpm : null));
      },

      closeSavedSummary() {
        if (!get().sessionSaved) return;
        clearWorkoutTimer();
        const { hrConnection, hrBpm } = get();
        set(idleSessionReset(hrConnection === 'connected' ? hrBpm : null));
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

      clearNotificationLog() {
        set({ notificationLog: [] });
      },
    }),
    {
      name: 'paddleerg-workout',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({
        phase: s.phase,
        startedAt: s.startedAt,
        samples: s.samples,
        metrics: s.metrics,
        cumulativeOffsets: s.cumulativeOffsets,
        lastDeviceTotals: s.lastDeviceTotals,
        lastSavedSummary: s.lastSavedSummary,
        sessionSaved: s.sessionSaved,
        savedWorkouts: s.savedWorkouts,
        recording: s.recording,
      }),
      merge: (persisted, current) => {
        const p = persisted as Partial<WorkoutState> | undefined;
        if (!p) return current;
        return {
          ...current,
          phase: p.phase ?? current.phase,
          startedAt: p.startedAt ?? current.startedAt,
          samples: Array.isArray(p.samples) ? p.samples : current.samples,
          metrics: p.metrics ?? current.metrics,
          cumulativeOffsets: p.cumulativeOffsets ?? current.cumulativeOffsets,
          lastDeviceTotals: p.lastDeviceTotals ?? current.lastDeviceTotals,
          lastSavedSummary: p.lastSavedSummary !== undefined ? p.lastSavedSummary : current.lastSavedSummary,
          recording: readRecording(p),
          sessionSaved: p.sessionSaved ?? current.sessionSaved,
          savedWorkouts: Array.isArray(p.savedWorkouts)
            ? p.savedWorkouts.map(readSavedWorkout)
            : current.savedWorkouts,
        };
      },
      onRehydrateStorage: () => (_state, error) => {
        if (error) return;
        // Defer so the store binding is complete before restarting the timer.
        Promise.resolve().then(() => restartTimerAfterRehydrate());
      },
    }
  )
);

useWorkoutStore.subscribe((next, prev) => {
  const recording = trackRecording(prev, next);
  if (recording !== next.recording) useWorkoutStore.setState({ recording });
});
