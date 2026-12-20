import type { LiveMetrics, WorkoutSample } from '@/src/ble/types';

export type WorkoutPhase = 'idle' | 'active' | 'paused' | 'finished';

/** Absolute FTMS counters that restart at 0 when the ERG resets. */
export const CUMULATIVE_METRIC_KEYS = [
  'distanceMeters',
  'strokeCount',
  'totalEnergyKcal',
] as const;

export type CumulativeMetricKey = (typeof CUMULATIVE_METRIC_KEYS)[number];

export type DeviceTotals = Partial<Record<CumulativeMetricKey, number>>;

export interface WorkoutSummary {
  startedAt: number;
  endedAt: number;
  metrics: LiveMetrics;
  samples: WorkoutSample[];
}

export interface SessionSnapshot {
  phase: WorkoutPhase;
  startedAt: number | null;
  metrics: LiveMetrics;
  samples: WorkoutSample[];
}

export interface CumulativeDeviceState {
  /** Added to each raw device reading so session totals survive ERG resets. */
  offsets: DeviceTotals;
  /** Last raw absolute values from the machine (pre-offset). */
  lastDevice: DeviceTotals;
}

export const EMPTY_CUMULATIVE: CumulativeDeviceState = { offsets: {}, lastDevice: {} };

/**
 * Map absolute FTMS counters onto continuous session totals.
 * When the machine resets (raw drops), the previous raw value is folded into the offset.
 */
export function applyCumulativeDeviceMetrics(
  parsed: LiveMetrics,
  cumulative: CumulativeDeviceState
): { metrics: LiveMetrics; cumulative: CumulativeDeviceState } {
  const offsets: DeviceTotals = { ...cumulative.offsets };
  const lastDevice: DeviceTotals = { ...cumulative.lastDevice };
  const metrics: LiveMetrics = { ...parsed };

  for (const key of CUMULATIVE_METRIC_KEYS) {
    const raw = parsed[key];
    if (raw == null || !Number.isFinite(raw)) continue;
    const prev = lastDevice[key];
    if (prev != null && raw < prev) {
      offsets[key] = (offsets[key] ?? 0) + prev;
    }
    lastDevice[key] = raw;
    metrics[key] = (offsets[key] ?? 0) + raw;
  }

  return { metrics, cumulative: { offsets, lastDevice } };
}

export function isInProgress(phase: WorkoutPhase): boolean {
  return phase === 'active' || phase === 'paused';
}

export function elapsedFromStart(startedAt: number | null, now = Date.now()): number {
  if (startedAt == null) return 0;
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

/** Prefer app workout clock over FTMS machine elapsed while a session is in progress. */
export function withWorkoutElapsed(
  metrics: LiveMetrics,
  phase: WorkoutPhase,
  startedAt: number | null,
  now = Date.now(),
  pausedElapsedSeconds?: number
): LiveMetrics {
  if (phase === 'active' && startedAt != null) {
    return { ...metrics, elapsedSeconds: elapsedFromStart(startedAt, now) };
  }
  if (phase === 'paused' && pausedElapsedSeconds != null) {
    return { ...metrics, elapsedSeconds: pausedElapsedSeconds };
  }
  return metrics;
}

export function finishSession(
  state: SessionSnapshot,
  now = Date.now()
): {
  phase: 'finished';
  startedAt: number;
  metrics: LiveMetrics;
  lastSavedSummary: WorkoutSummary;
} | null {
  const lastSavedSummary = snapshotSession(state, now);
  if (!lastSavedSummary || !isInProgress(state.phase)) return null;
  return {
    phase: 'finished',
    startedAt: lastSavedSummary.startedAt,
    metrics: { ...lastSavedSummary.metrics },
    lastSavedSummary,
  };
}

export function snapshotSession(
  state: SessionSnapshot,
  now = Date.now()
): WorkoutSummary | null {
  if (!isInProgress(state.phase) && state.phase !== 'finished') return null;
  const elapsedSeconds =
    state.phase === 'active'
      ? elapsedFromStart(state.startedAt, now)
      : (state.metrics.elapsedSeconds ?? 0);
  const startedAt = state.startedAt ?? now - elapsedSeconds * 1000;
  const endedAt = startedAt + elapsedSeconds * 1000;
  const metrics = { ...state.metrics, elapsedSeconds };
  return {
    startedAt,
    endedAt,
    metrics: { ...metrics },
    samples: [...state.samples],
  };
}

/** Keep samples / elapsed; stop the clock until ERG is back and user resumes. */
export function pauseSession(
  state: SessionSnapshot,
  now = Date.now()
): {
  phase: 'paused';
  metrics: LiveMetrics;
} | null {
  if (state.phase !== 'active') return null;
  const elapsedSeconds = elapsedFromStart(state.startedAt, now);
  return {
    phase: 'paused',
    metrics: { ...state.metrics, elapsedSeconds },
  };
}

export function resumeSession(
  state: SessionSnapshot,
  now = Date.now()
): {
  phase: 'active';
  startedAt: number;
  metrics: LiveMetrics;
} | null {
  if (state.phase !== 'paused' && state.phase !== 'finished') return null;
  const elapsed = state.metrics.elapsedSeconds ?? 0;
  const startedAt = now - elapsed * 1000;
  return {
    phase: 'active',
    startedAt,
    metrics: { ...state.metrics, elapsedSeconds: elapsed },
  };
}

export function idleSessionReset(keepHrBpm: number | null): {
  phase: 'idle';
  startedAt: null;
  samples: [];
  lastSavedSummary: null;
  sessionSaved: false;
  metrics: LiveMetrics;
  error: null;
  cumulativeOffsets: DeviceTotals;
  lastDeviceTotals: DeviceTotals;
} {
  return {
    phase: 'idle',
    startedAt: null,
    samples: [],
    lastSavedSummary: null,
    sessionSaved: false,
    metrics: keepHrBpm != null ? { heartRateBpm: keepHrBpm } : {},
    error: null,
    cumulativeOffsets: {},
    lastDeviceTotals: {},
  };
}
