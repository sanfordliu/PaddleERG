import type { ConnectionState, LiveMetrics, WorkoutSample } from '@/src/ble/types';
import type { WorkoutPhase, WorkoutSummary } from '@/src/store/workoutSession';
import type { StravaSportType } from '@/src/strava/config';

/**
 * Bump when the shape of SavedWorkout changes, and extend readSavedWorkout to upgrade old ones.
 *
 * Version 2 counts session totals from Start. Version 1 totals can include metres from before it,
 * and nothing in the workout shows which ones do.
 */
export const WORKOUT_FORMAT_VERSION = 2;
const OLDEST_VERSION = 1;

export interface WorkoutPause {
  startedAt: number;
  endedAt: number;
}

/** "unknown" is a workout with heart rate saved before the source was recorded. */
export type HeartRateSource = 'strap' | 'watch' | 'erg' | 'mixed' | 'unknown';

export interface SessionRecording {
  /**
   * Becomes the saved workout's ID. It is set at Start, so saving the same session twice, such as
   * after a reload that brought back an old copy, never makes two workouts.
   */
  id?: string;
  /** When the user first pressed Start. */
  startedAt: number;
  pauses: WorkoutPause[];
  heartRateSource: HeartRateSource | null;
}

export interface WorkoutDetails {
  /** Null only for workouts saved before the sport was recorded. */
  sportType: StravaSportType | null;
  /** Session effort on the 0–10 CR-10 scale, or null when the user skipped it. */
  effortRating: number | null;
  /** Missing on workouts saved before it was recorded. */
  context?: WorkoutContext;
}

/** What was in use at the time, which cannot be worked out later. */
export interface WorkoutContext {
  timeZone: string | null;
  ergName: string | null;
  bands: { version: 1 } & Record<string, unknown>;
}

/** `startedAt` and `endedAt` are real clock times; active time is `metrics.elapsedSeconds`. */
export interface SavedWorkout extends WorkoutSummary, SessionRecording, WorkoutDetails {
  id: string;
  version: number;
}

export const EFFORT_OPTIONS = [
  { value: 2, label: 'Easy' },
  { value: 3, label: 'Moderate' },
  { value: 5, label: 'Hard' },
  { value: 7, label: 'Very hard' },
  { value: 10, label: 'Max' },
] as const;

export function effortLabel(rating: number | null | undefined): string | null {
  return EFFORT_OPTIONS.find((o) => o.value === rating)?.label ?? null;
}

export function createWorkoutId(): string {
  // randomUUID is missing on native and on plain-http pages.
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  const random = () => Math.random().toString(36).slice(2, 12).padEnd(10, '0');
  return `${Date.now().toString(36)}-${random()}${random()}`;
}

interface TrackedSession {
  phase: WorkoutPhase;
  startedAt: number | null;
  metrics: LiveMetrics;
  samples: WorkoutSample[];
  hrConnection: ConnectionState;
  hrBpm: number | null;
  watchLive?: boolean;
  watchBpm?: number | null;
  recording: SessionRecording | null;
}

/**
 * Work out what a store change means for the recording. The session's `startedAt` changes only on
 * start and on resume, when it moves forward by the length of the pause, so every way of pausing
 * (button, lost ERG, page reload) is covered without a hook in each one.
 */
export function trackRecording(
  prev: TrackedSession,
  next: TrackedSession
): SessionRecording | null {
  const { startedAt, samples } = next;
  let recording = next.recording;
  if (next.phase !== 'active' || startedAt == null) return recording;

  const activeMs = (next.metrics.elapsedSeconds ?? 0) * 1000;
  const clockMoved = startedAt !== prev.startedAt;
  if (!recording || (clockMoved && activeMs === 0 && samples.length === 0)) {
    recording = { id: createWorkoutId(), startedAt, pauses: [], heartRateSource: null };
  } else if (clockMoved && prev.startedAt != null && startedAt > prev.startedAt) {
    const pause = { startedAt: prev.startedAt + activeMs, endedAt: startedAt + activeMs };
    recording = { ...recording, pauses: [...recording.pauses, pause] };
  }

  const heartRate = samples[samples.length - 1]?.metrics.heartRateBpm ?? 0;
  if (samples !== prev.samples && heartRate > 0) {
    const source =
      next.hrConnection === 'connected' && next.hrBpm != null
        ? 'strap'
        : next.watchLive && next.watchBpm != null
          ? 'watch'
          : 'erg';
    const known = recording.heartRateSource;
    const heartRateSource = known == null || known === source ? source : 'mixed';
    if (heartRateSource !== known) recording = { ...recording, heartRateSource };
  }
  return recording;
}

export function toSavedWorkout(
  summary: WorkoutSummary,
  recording: SessionRecording | null,
  details: WorkoutDetails
): SavedWorkout {
  // Saving the same session again gives the same ID. Two tabs can end one session at different
  // points, and those are different workouts that must not replace each other.
  const end = [summary.endedAt, summary.samples.length].map((n) => Math.round(n).toString(36)).join('-');
  return {
    ...summary,
    ...(recording ?? inferRecording(summary.startedAt, summary.samples)),
    ...details,
    id: recording?.id ? `${recording.id}-${end}` : createWorkoutId(),
    version: WORKOUT_FORMAT_VERSION,
  };
}

/** Elapsed seconds are whole, so shorter shifts are rounding rather than a pause. */
const MIN_INFERRED_PAUSE_MS = 2000;

/**
 * Rebuild the recording for data from before it was tracked. Each sample holds its clock time and
 * its active time, so a jump in the difference between them is a pause.
 */
export function inferRecording(
  startedAt: number,
  samples: readonly WorkoutSample[]
): SessionRecording {
  const pauses: WorkoutPause[] = [];
  let first: number | null = null;
  let offset = startedAt;
  let lastT = startedAt;
  for (const { t, metrics } of samples) {
    if (metrics?.elapsedSeconds == null) continue;
    const next = t - metrics.elapsedSeconds * 1000;
    if (first == null) first = next;
    else if (next - offset >= MIN_INFERRED_PAUSE_MS) {
      pauses.push({ startedAt: Math.max(lastT, t - (next - offset)), endedAt: t });
    }
    offset = next;
    lastT = t;
  }
  if (first != null && startedAt - offset >= MIN_INFERRED_PAUSE_MS) {
    pauses.push({ startedAt: lastT, endedAt: lastT + (startedAt - offset) });
  }
  const hasHeartRate = samples.some((s) => (s.metrics?.heartRateBpm ?? 0) > 0);
  return {
    startedAt: Math.min(startedAt, first ?? startedAt),
    pauses,
    heartRateSource: hasHeartRate ? 'unknown' : null,
  };
}

/** Restore the open session's recording, rebuilding it if an older app version stored it. */
export function readRecording(stored: Partial<TrackedSession>): SessionRecording | null {
  if (stored.recording) return stored.recording;
  if (stored.startedAt == null) return null;
  return inferRecording(stored.startedAt, stored.samples ?? []);
}

/** Return a stored workout in the current format. Never drops a workout or its samples. */
export function readSavedWorkout(stored: Partial<SavedWorkout>, index: number): SavedWorkout {
  if (stored.version != null && stored.id) return stored as SavedWorkout;
  const samples = Array.isArray(stored.samples) ? stored.samples : [];
  const startedAt = stored.startedAt ?? samples[0]?.t ?? 0;
  const endedAt = stored.endedAt ?? samples[samples.length - 1]?.t ?? startedAt;
  return {
    ...stored,
    ...inferRecording(startedAt, samples),
    // Derived rather than random: this can run again before the upgraded copy is stored.
    id: `legacy-${endedAt}-${index}`,
    version: OLDEST_VERSION,
    endedAt,
    metrics: stored.metrics ?? {},
    samples,
    sportType: null,
    effortRating: null,
  };
}
