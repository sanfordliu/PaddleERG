import type { LiveMetrics, WorkoutSample } from '@/src/ble/types';
import {
  averagePace,
  runResults,
  type IntervalRun,
  type SessionTotals,
  type StructuredResult,
} from '@/src/workouts/core/engine';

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
  /** Present when the session followed a structured workout. */
  structured?: StructuredResult;
}

export interface SessionSnapshot {
  phase: WorkoutPhase;
  startedAt: number | null;
  metrics: LiveMetrics;
  samples: WorkoutSample[];
  /** Active time while the clock is stopped. `metrics.elapsedSeconds` drops the fraction. */
  frozenElapsedMs?: number | null;
  intervalRun?: IntervalRun | null;
}

/** How far a counter moved between two raw readings, or null for a reading to ignore. */
function counterDelta(previous: number, raw: number): number | null {
  if (raw >= previous) return raw - previous;
  // A large drop is a reset, so everything since zero is new. A small one is a
  // late or corrected reading, and counting on from it would add metres twice.
  return raw <= previous / 2 ? raw : null;
}

/**
 * Applies one erg reading to the session.
 *
 * The erg reports running totals that began before the session did and carry on
 * while it is paused, so only increases seen while active are counted. The first
 * reading after connecting sets the baseline.
 */
export function applyDeviceReading(
  current: LiveMetrics,
  reading: LiveMetrics,
  lastDevice: DeviceTotals,
  phase: WorkoutPhase
): { metrics: LiveMetrics; lastDevice: DeviceTotals } {
  const nextDevice: DeviceTotals = { ...lastDevice };
  const metrics: LiveMetrics = { ...current, ...reading };

  for (const key of CUMULATIVE_METRIC_KEYS) {
    const raw = reading[key];
    if (raw == null || !Number.isFinite(raw)) continue;
    const previous = lastDevice[key];
    const delta = previous == null ? 0 : counterDelta(previous, raw);
    if (delta != null) nextDevice[key] = raw;
    if (phase === 'active') metrics[key] = (current[key] ?? 0) + (delta ?? 0);
    else if (phase !== 'idle') metrics[key] = current[key];
  }

  return { metrics: phase === 'finished' ? current : metrics, lastDevice: nextDevice };
}

export function isInProgress(phase: WorkoutPhase): boolean {
  return phase === 'active' || phase === 'paused';
}

export function elapsedFromStart(startedAt: number | null, now = Date.now()): number {
  if (startedAt == null) return 0;
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

/** Active time so far, without paused time. */
export function sessionElapsedMs(state: SessionSnapshot, now = Date.now()): number {
  if (state.phase === 'active') {
    return state.startedAt == null ? 0 : Math.max(0, now - state.startedAt);
  }
  return state.frozenElapsedMs ?? (state.metrics.elapsedSeconds ?? 0) * 1000;
}

export function sessionTotals(state: SessionSnapshot, now = Date.now()): SessionTotals {
  return {
    elapsedMs: sessionElapsedMs(state, now),
    distanceMeters: state.metrics.distanceMeters ?? 0,
    strokeCount: state.metrics.strokeCount ?? 0,
  };
}

/** The erg's own average covers metres outside the session, so work it out from the totals. */
export function withSessionAveragePace(metrics: LiveMetrics, phase: WorkoutPhase): LiveMetrics {
  if (!isInProgress(phase) || metrics.distanceMeters == null) return metrics;
  const pace = averagePace(metrics.elapsedSeconds ?? 0, metrics.distanceMeters);
  return { ...metrics, averagePaceSecondsPer500m: pace ?? undefined };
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
  frozenElapsedMs: number;
} | null {
  const lastSavedSummary = snapshotSession(state, now);
  if (!lastSavedSummary || !isInProgress(state.phase)) return null;
  return {
    phase: 'finished',
    startedAt: lastSavedSummary.startedAt,
    metrics: { ...lastSavedSummary.metrics },
    lastSavedSummary,
    frozenElapsedMs: sessionElapsedMs(state, now),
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
  const metrics = withSessionAveragePace({ ...state.metrics, elapsedSeconds }, state.phase);
  return {
    startedAt,
    endedAt,
    metrics: { ...metrics },
    samples: [...state.samples],
    ...(state.intervalRun
      ? {
          structured: {
            workout: state.intervalRun.workout,
            steps: runResults(state.intervalRun),
          },
        }
      : {}),
  };
}

/** Keep samples / elapsed; stop the clock until ERG is back and user resumes. */
export function pauseSession(
  state: SessionSnapshot,
  now = Date.now()
): {
  phase: 'paused';
  metrics: LiveMetrics;
  frozenElapsedMs: number;
} | null {
  if (state.phase !== 'active') return null;
  const elapsedSeconds = elapsedFromStart(state.startedAt, now);
  return {
    phase: 'paused',
    metrics: { ...state.metrics, elapsedSeconds },
    frozenElapsedMs: sessionElapsedMs(state, now),
  };
}

export function resumeSession(
  state: SessionSnapshot,
  now = Date.now()
): {
  phase: 'active';
  startedAt: number;
  metrics: LiveMetrics;
  frozenElapsedMs: null;
} | null {
  if (state.phase !== 'paused' && state.phase !== 'finished') return null;
  return {
    phase: 'active',
    startedAt: now - sessionElapsedMs(state, now),
    metrics: { ...state.metrics, elapsedSeconds: state.metrics.elapsedSeconds ?? 0 },
    frozenElapsedMs: null,
  };
}

export function idleSessionReset(keepHrBpm: number | null): {
  phase: 'idle';
  startedAt: null;
  samples: [];
  lastSavedSummary: null;
  sessionSaved: false;
  savedTo: null;
  keptElsewhere: false;
  sessionOwner: null;
  metrics: LiveMetrics;
  error: null;
  frozenElapsedMs: null;
  intervalRun: null;
  countdown: null;
} {
  return {
    phase: 'idle',
    startedAt: null,
    samples: [],
    lastSavedSummary: null,
    sessionSaved: false,
    savedTo: null,
    keptElsewhere: false,
    sessionOwner: null,
    metrics: keepHrBpm != null ? { heartRateBpm: keepHrBpm } : {},
    error: null,
    frozenElapsedMs: null,
    intervalRun: null,
    countdown: null,
  };
}
