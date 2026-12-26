import { resolveMaxHr } from '@/src/metrics/bandDefaults';
import type { TargetConfig, TargetMetricId } from '@/src/metrics/bands';
import {
  SUSTAINED_SECONDS,
  type EffortDuration,
  type WorkoutEffort,
} from '@/src/metrics/trainingEfforts';
import type { StravaSportType } from '@/src/strava/config';

/** Max heart rate is shared by all sports. Pace is separate for each one. */
export type BandKind = 'maxHr' | StravaSportType;

export interface Band {
  /** Beats per minute for max HR, threshold seconds per 500 m for a sport. */
  value: number;
  /** End of the newest workout used. Only later workouts can lower the band. */
  evidenceAt: number;
  /** Max HR only: a raised value proves a minimum, so a higher age estimate still wins. */
  atLeast?: boolean;
  /** Pace only: true when a short and a long effort agree, false for a cautious estimate. */
  confident?: boolean;
}

export type BandReason = 'first' | 'best-effort' | 'high-heart-rate' | 'hard-efforts-lower';

export interface BandChange {
  kind: BandKind;
  /** Value in use before; null when the sport still had its starting estimate. */
  from: number | null;
  previous: Band | null;
  next: Band;
  reason: BandReason;
  /** Workouts up to this time no longer count, once a lower band replaces them. */
  since?: number;
  seen?: boolean;
}

type PerBand<T> = Partial<Record<BandKind, T>>;

export interface TrainingState {
  efforts: WorkoutEffort[];
  bands: PerBand<Band>;
  /** Only workouts after this time count. Moves on undo, "keep current" and lowering. */
  since: PerBand<number>;
  /** Latest applied change of each band, for the note and undo. */
  applied: PerBand<BandChange>;
  /** Large changes waiting for an answer. */
  asking: PerBand<BandChange>;
}

export interface TrainingContext {
  birthYear: number | null;
  /** Max HR typed in by the user; never replaced. */
  manualMaxHr: number | null;
}

export const EMPTY_TRAINING: TrainingState = {
  efforts: [],
  bands: {},
  since: {},
  applied: {},
  asking: {},
};

const DAY_MS = 86_400_000;
/** Older efforts say little about current fitness. */
export const EFFORT_WINDOW_DAYS = 90;

/** Changes up to these sizes apply on their own; larger ones ask first. */
export const SMALL_PACE_CHANGE = 0.03;
export const SMALL_MAX_HR_CHANGE = 5;

const LOWER_AFTER_DAYS = 3;
/** Changes smaller than this are normal day-to-day variation. */
const MIN_FASTER = 0.005;
const MIN_SLOWER = 0.02;
const MIN_MAX_HR_DROP = 3;

const HARD_RATING = 7;
const ALL_OUT_RATING = 10;
const HARD_HR_SHARE = 0.85;
/** Longer workouts are paced for endurance, so a slow best 10 minutes proves nothing. */
const MAX_HARD_SECONDS = 3600;

/**
 * Speed held for t seconds follows threshold * (1 + k / t), where k is how long the paddler's
 * reserve lasts. 40 s is typical in rowing. A lower fitted k usually means the short effort was
 * not all-out, which would make the threshold too fast, so k never goes below the typical value.
 */
const TYPICAL_RESERVE = 40;
const MAX_RESERVE = 90;
const SHORT: EffortDuration[] = [180, 300, 480];
const LONG: EffortDuration[] = [SUSTAINED_SECONDS, 900, 1200, 1800];

function fitReserve(shortSpeed: number, short: number, longSpeed: number, long: number): number {
  const ratio = shortSpeed / longSpeed;
  const denominator = 1 / short - ratio / long;
  return denominator <= 0 ? MAX_RESERVE : (ratio - 1) / denominator;
}

/** Threshold pace from the fastest short and long efforts, or null without a 10-minute effort. */
export function thresholdPace(
  efforts: readonly WorkoutEffort[]
): { pace: number; confident: boolean } | null {
  const best = (seconds: EffortDuration) =>
    Math.max(0, ...efforts.map((e) => e.bestSpeed[seconds] ?? 0));
  let result: { speed: number; confident: boolean } | null = null;
  for (const long of LONG) {
    const longSpeed = best(long);
    if (!longSpeed) continue;
    const fits = SHORT.filter((short) => short * 3 <= long && best(short) > 0).map((short) =>
      fitReserve(best(short), short, longSpeed, long)
    );
    const fitted = Math.max(0, ...fits);
    const reserve = Math.min(MAX_RESERVE, Math.max(TYPICAL_RESERVE, fitted));
    const speed = longSpeed / (1 + reserve / long);
    if (!result || speed > result.speed) {
      result = { speed, confident: long >= 900 && fitted >= TYPICAL_RESERVE && fitted <= MAX_RESERVE };
    }
  }
  return result && { pace: 500 / result.speed, confident: result.confident };
}

/** Max HR we can judge effort against. Null while it would only be a guess at the user's age. */
function knownMaxHr(state: TrainingState, ctx: TrainingContext): number | null {
  if (ctx.manualMaxHr == null && !state.bands.maxHr && ctx.birthYear == null) return null;
  return resolveMaxHr({ maxHr: ctx.manualMaxHr }, ctx.birthYear, state.bands.maxHr);
}

/** A continuous effort of 10 minutes or more that the rating or heart rate shows was hard. */
export function isHardEffort(effort: WorkoutEffort, maxHr: number | null): boolean {
  if (!effort.even || effort.activeSeconds > MAX_HARD_SECONDS) return false;
  if ((effort.effortRating ?? 0) >= HARD_RATING) return true;
  return maxHr != null && effort.sustainedHr != null && effort.sustainedHr >= maxHr * HARD_HR_SHARE;
}

function recentEfforts(state: TrainingState, sport: StravaSportType, now: number) {
  return state.efforts.filter(
    (e) => e.sportType === sport && e.endedAt >= now - EFFORT_WINDOW_DAYS * DAY_MS
  );
}

/** Values from the last three days with an effort, or null when there are fewer than three. */
function lastDays(
  efforts: readonly WorkoutEffort[],
  valueOf: (sameDay: WorkoutEffort[]) => number | null
): { values: number[]; firstAt: number } | null {
  const days = new Map<string, WorkoutEffort[]>();
  for (const e of [...efforts].sort((a, b) => a.endedAt - b.endedAt)) {
    const day = new Date(e.endedAt).toDateString();
    days.set(day, [...(days.get(day) ?? []), e]);
  }
  const last = [...days.values()].slice(-LOWER_AFTER_DAYS);
  if (last.length < LOWER_AFTER_DAYS) return null;
  const values = last.map(valueOf).filter((v) => v != null);
  return values.length === last.length ? { values, firstAt: last[0][0].endedAt } : null;
}

const newestAt = (efforts: readonly WorkoutEffort[]) => Math.max(...efforts.map((e) => e.endedAt));

function paceChange(
  state: TrainingState,
  sport: StravaSportType,
  ctx: TrainingContext,
  now: number
): BandChange | null {
  const band = state.bands[sport] ?? null;
  const since = state.since[sport] ?? 0;
  const efforts = recentEfforts(state, sport, now).filter((e) => e.endedAt > since);
  const maxHr = knownMaxHr(state, ctx);
  const hard = efforts.filter((e) => isHardEffort(e, maxHr));
  const estimate = thresholdPace(efforts);
  if (!estimate || (!band && !hard.length)) return null;

  const base = { kind: sport, from: band?.value ?? null, previous: band };
  if (!band || estimate.pace < band.value * (1 - MIN_FASTER)) {
    return {
      ...base,
      next: { value: estimate.pace, confident: estimate.confident, evidenceAt: newestAt(efforts) },
      reason: band ? 'best-effort' : 'first',
    };
  }

  const later = hard.filter((e) => e.endedAt > band.evidenceAt);
  const days = lastDays(later, (sameDay) => thresholdPace(sameDay)?.pace ?? null);
  if (!days || days.values.some((pace) => pace < band.value * (1 + MIN_SLOWER))) return null;
  return {
    ...base,
    next: { value: Math.min(...days.values), confident: false, evidenceAt: newestAt(later) },
    reason: 'hard-efforts-lower',
    since: days.firstAt - 1,
  };
}

function maxHrChange(state: TrainingState, ctx: TrainingContext): BandChange | null {
  if (ctx.manualMaxHr != null) return null;
  const band = state.bands.maxHr ?? null;
  const current = resolveMaxHr({ maxHr: null }, ctx.birthYear, band);
  const since = state.since.maxHr ?? 0;
  const efforts = state.efforts.filter((e) => e.peakHr != null && e.endedAt > since);
  if (!efforts.length) return null;

  const base = { kind: 'maxHr' as const, from: current, previous: band };
  const peakOf = (list: readonly WorkoutEffort[]) => Math.max(...list.map((e) => e.peakHr ?? 0));
  const peak = peakOf(efforts);
  if (peak > current) {
    return {
      ...base,
      next: { value: peak, atLeast: true, evidenceAt: newestAt(efforts) },
      reason: 'high-heart-rate',
    };
  }

  const allOut = efforts.filter(
    (e) => e.effortRating === ALL_OUT_RATING && e.even && e.endedAt > (band?.evidenceAt ?? 0)
  );
  const days = lastDays(allOut, peakOf);
  if (!days || days.values.some((v) => v > current - MIN_MAX_HR_DROP)) return null;
  return {
    ...base,
    next: { value: Math.max(...days.values), evidenceAt: newestAt(allOut) },
    reason: 'hard-efforts-lower',
    since: days.firstAt - 1,
  };
}

function without<T>(map: PerBand<T>, kind: BandKind): PerBand<T> {
  const next = { ...map };
  delete next[kind];
  return next;
}

function apply(state: TrainingState, change: BandChange): TrainingState {
  const { kind, next, since } = change;
  return {
    ...state,
    bands: { ...state.bands, [kind]: next },
    since: since == null ? state.since : { ...state.since, [kind]: since },
    applied: { ...state.applied, [kind]: change },
    asking: without(state.asking, kind),
  };
}

/** The first pace bands replace a guess with no history behind it, so they always ask. */
export function isSmallChange({ kind, from, next }: BandChange): boolean {
  if (from == null) return false;
  const difference = Math.abs(next.value - from);
  return kind === 'maxHr'
    ? difference <= SMALL_MAX_HR_CHANGE
    : difference <= from * SMALL_PACE_CHANGE;
}

function settle(state: TrainingState, kind: BandKind, change: BandChange | null): TrainingState {
  if (!change) return { ...state, asking: without(state.asking, kind) };
  if (isSmallChange(change)) return apply(state, change);
  return { ...state, asking: { ...state.asking, [kind]: change } };
}

function findChange(
  state: TrainingState,
  kind: BandKind,
  ctx: TrainingContext,
  now: number
): BandChange | null {
  return kind === 'maxHr' ? maxHrChange(state, ctx) : paceChange(state, kind, ctx, now);
}

/** Add one completed workout and recalculate the bands it can affect. */
export function addEffort(
  state: TrainingState,
  effort: WorkoutEffort,
  ctx: TrainingContext
): TrainingState {
  if (state.efforts.some((e) => e.id === effort.id)) return state;
  let next: TrainingState = { ...state, efforts: [...state.efforts, effort] };
  // Max HR first, because it decides which efforts were hard.
  const kinds: BandKind[] = effort.sportType ? ['maxHr', effort.sportType] : ['maxHr'];
  for (const kind of kinds) {
    next = settle(next, kind, findChange(next, kind, ctx, effort.endedAt));
  }
  return next;
}

/**
 * Forget deleted workouts. Open questions are asked again from what is left. The latest change of a
 * band is worked out again too, so a band does not stay on a workout that no longer exists.
 */
export function removeEfforts(
  state: TrainingState,
  ids: ReadonlySet<string>,
  ctx: TrainingContext
): TrainingState {
  const removed = state.efforts.filter((e) => ids.has(e.id));
  if (!removed.length) return state;
  let next: TrainingState = { ...state, efforts: state.efforts.filter((e) => !ids.has(e.id)) };
  const kinds = new Set<BandKind>(['maxHr']);
  for (const { sportType } of removed) if (sportType) kinds.add(sportType);
  for (const kind of kinds) {
    const applied = next.applied[kind];
    // A lower band also moved the start of what counts, and what it was before is not known.
    if (applied && applied.reason !== 'hard-efforts-lower') {
      const { previous } = applied;
      const before: TrainingState = {
        ...next,
        bands: previous ? { ...next.bands, [kind]: previous } : without(next.bands, kind),
        applied: without(next.applied, kind),
      };
      const again = findChange(before, kind, ctx, applied.next.evidenceAt);
      if (again?.next.value !== applied.next.value) next = settle(before, kind, again);
    }
    const asking = next.asking[kind];
    if (asking) next = settle(next, kind, findChange(next, kind, ctx, asking.next.evidenceAt));
  }
  return next;
}

export function acceptChange(state: TrainingState, kind: BandKind): TrainingState {
  const change = state.asking[kind];
  return change ? apply(state, { ...change, seen: true }) : state;
}

/** Keep the current band. Only later workouts can suggest another change. */
export function declineChange(state: TrainingState, kind: BandKind, now: number): TrainingState {
  if (!state.asking[kind]) return state;
  return {
    ...state,
    since: { ...state.since, [kind]: now },
    asking: without(state.asking, kind),
  };
}

export function undoChange(state: TrainingState, kind: BandKind, now: number): TrainingState {
  const change = state.applied[kind];
  if (!change) return state;
  const { previous } = change;
  return {
    ...state,
    bands: previous ? { ...state.bands, [kind]: previous } : without(state.bands, kind),
    since: { ...state.since, [kind]: now },
    applied: without(state.applied, kind),
    asking: without(state.asking, kind),
  };
}

export function markSeen(state: TrainingState, kind: BandKind): TrainingState {
  const change = state.applied[kind];
  return change
    ? { ...state, applied: { ...state.applied, [kind]: { ...change, seen: true } } }
    : state;
}

/** Workouts and proven hard efforts in a sport within the window. */
export function recentCounts(
  state: TrainingState,
  sport: StravaSportType,
  ctx: TrainingContext,
  now: number
): { workouts: number; hard: number } {
  const efforts = recentEfforts(state, sport, now);
  const maxHr = knownMaxHr(state, ctx);
  return { workouts: efforts.length, hard: efforts.filter((e) => isHardEffort(e, maxHr)).length };
}

/** Shares of threshold speed, starting from rowing practice; no paddling standard was found. */
const PACE_BANDS = [
  { name: 'Easy', from: 0.8, to: 0.9 },
  { name: 'Steady', from: 0.9, to: 0.96 },
  { name: 'Threshold', from: 0.96, to: 1.02 },
  { name: 'Hard', from: 1.02, to: 1.1 },
] as const;

export interface PaceBand {
  name: (typeof PACE_BANDS)[number]['name'];
  /** Seconds per 500 m. */
  fast: number;
  slow: number;
}

export function paceBands(threshold: number): PaceBand[] {
  return PACE_BANDS.map(({ name, from, to }) => ({
    name,
    fast: Math.round(threshold / to),
    slow: Math.round(threshold / from),
  }));
}

/** The pace tiles aim for the steady band unless the user set their own target. */
export function resolveTarget(
  cfg: TargetConfig,
  id: TargetMetricId,
  threshold: number | null | undefined
): TargetConfig {
  if (cfg.userModified || threshold == null || (id !== 'pace' && id !== 'avgPace')) return cfg;
  const steady = paceBands(threshold)[1];
  return { ...cfg, lo: steady.fast, hi: steady.slow };
}
