import {
  BEST_EFFORT_DURATIONS,
  HARD_SESSIONS_IN_7_DAYS,
  NEW_USER_MAX_SECONDS,
  NEW_USER_WORKOUTS,
  SESSION_LENGTH_HEADROOM,
  WEEKLY_TIME_HEADROOM,
  allBaselineTargets,
  draftIntensity,
  isBaselineSport,
  nextRetestAt,
  thresholdPaceOf,
  type BaselineSport,
  type AiWorkoutDraft,
  type BestEffortDuration,
  type Feeling,
  type LoadContext,
  type LoadHistorySession,
  type OtherTraining,
  usualStrokeRateSpm,
} from '@paddleerg/shared';
import {
  getAccountStore,
  BASELINE_KEY,
  PROFILE_KEY,
  SETTINGS_KEY,
  TRAINING_KEY,
} from '../account/store';
import type { BaselineState } from './baseline';
import { readGoalText } from './goalText';
import { ageRangeFromBirthYear } from './known';

const DAY_MS = 86_400_000;
const SPORTS = new Set(['StandUpPaddling', 'Rowing', 'Canoeing', 'Kayaking']);

export interface RecentTrainingSummary {
  daysAgo: number;
  activeMinutes: number;
  distanceMeters: number | null;
  hard: boolean;
  sport: string | null;
}

export interface AllowedLoad {
  newUser: boolean;
  maxSessionMinutes: number | null;
  hardSessionsLast7Days: number;
  hardAllowedToday: boolean;
  remainingWeeklyMinutes: number | null;
}

export interface WorkoutBandsForModel {
  sport: string | null;
  thresholdPaceSecondsPer500m: number | null;
  paceBands: { name: string; fromShare: number; toShare: number }[];
  maxHeartRateBpm: number | null;
  maxHeartRateSource: 'user' | 'measured' | 'age' | null;
}

export interface WorkoutModelContext {
  goals: { text: string } | null;
  bands: WorkoutBandsForModel;
  ageRange: ReturnType<typeof ageRangeFromBirthYear>;
  recentTraining: RecentTrainingSummary[];
  allowedLoad: AllowedLoad;
  feeling: Feeling;
  baseline?: Record<string, unknown> | null;
}

export interface WorkoutBuildContext {
  model: WorkoutModelContext;
  load: LoadContext;
  sport: string | null;
}

function asSport(value: unknown): string | null {
  return typeof value === 'string' && SPORTS.has(value) ? value : null;
}

function readThreshold(training: unknown, sport: string | null): number | null {
  if (!sport || !training || typeof training !== 'object') return null;
  const bands = (training as { bands?: Record<string, { value?: unknown }> }).bands;
  const value = bands?.[sport]?.value;
  return typeof value === 'number' && value >= 60 && value <= 900 ? Math.round(value) : null;
}

function readMaxHr(profileDoc: unknown): {
  bpm: number | null;
  source: WorkoutBandsForModel['maxHeartRateSource'];
} {
  const data = profileDoc as
    | {
        profile?: {
          maxHeartRate?: { bpm?: unknown; source?: unknown };
          birthYear?: unknown;
        };
        hrZones?: { maxHr?: unknown };
      }
    | undefined;
  const recorded = data?.profile?.maxHeartRate;
  if (typeof recorded?.bpm === 'number' && recorded.bpm >= 80 && recorded.bpm <= 230) {
    const source =
      recorded.source === 'user' || recorded.source === 'measured' || recorded.source === 'age'
        ? recorded.source
        : 'user';
    return { bpm: Math.round(recorded.bpm), source };
  }
  if (typeof data?.hrZones?.maxHr === 'number') {
    return { bpm: Math.round(data.hrZones.maxHr), source: 'user' };
  }
  return { bpm: null, source: null };
}

function effortOf(calculated: unknown): { bestSpeed?: Partial<Record<number, number>>; hard?: boolean } {
  if (!calculated || typeof calculated !== 'object') return {};
  const effort = (calculated as { effort?: { bestSpeed?: Partial<Record<number, number>> } }).effort;
  return effort ?? {};
}

function isHardSession(
  workout: {
    effortRating: number | null;
    calculated: unknown;
    summary: { activeSeconds: number };
  },
  maxHr: number | null
): boolean {
  const effort = (
    workout.calculated as {
      effort?: {
        even?: boolean;
        sustainedHr?: number | null;
        activeSeconds?: number;
      };
    } | null
  )?.effort;
  const seconds = effort?.activeSeconds ?? workout.summary.activeSeconds;
  if (!effort?.even || seconds < 600 || seconds > 3600) return false;
  if ((workout.effortRating ?? 0) >= 7) return true;
  return maxHr != null && effort.sustainedHr != null && effort.sustainedHr >= maxHr * 0.85;
}

async function listRecent(userId: string, now: number) {
  const store = getAccountStore();
  const collected: Awaited<ReturnType<typeof store.listWorkouts>>['workouts'] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 4; page++) {
    const listed = await store.listWorkouts(userId, 50, cursor);
    collected.push(...listed.workouts);
    if (!listed.cursor) break;
    cursor = listed.cursor;
    const oldest = listed.workouts[listed.workouts.length - 1]?.summary.startedAt ?? now;
    if (oldest < now - 30 * DAY_MS) break;
  }
  return collected.filter(
    (workout) =>
      workout.summary.source === 'paddleerg' &&
      !workout.excludedFromBands &&
      workout.summary.startedAt >= now - 30 * DAY_MS &&
      workout.summary.startedAt <= now
  );
}

function bestPaces(
  workouts: Awaited<ReturnType<typeof listRecent>>
): Partial<Record<BestEffortDuration, number>> {
  const best: Partial<Record<BestEffortDuration, number>> = {};
  for (const workout of workouts) {
    const speeds = effortOf(workout.calculated).bestSpeed ?? {};
    for (const duration of BEST_EFFORT_DURATIONS) {
      const speed = speeds[duration];
      if (speed == null || speed <= 0) continue;
      const pace = Math.round(500 / speed);
      if (best[duration] == null || pace < best[duration]!) best[duration] = pace;
    }
  }
  return best;
}

function allowedLoad(history: LoadHistorySession[], now: number): AllowedLoad {
  const recent = history.filter((s) => s.startedAt >= now - 30 * DAY_MS);
  const newUser = recent.length < NEW_USER_WORKOUTS;
  const longest = Math.max(0, ...recent.map((s) => s.activeSeconds));
  const fourWeeks = history.filter((s) => s.startedAt >= now - 28 * DAY_MS);
  const average = fourWeeks.reduce((sum, s) => sum + s.activeSeconds, 0) / 4;
  const week = history
    .filter((s) => s.startedAt >= now - 7 * DAY_MS)
    .reduce((sum, s) => sum + s.activeSeconds, 0);
  const hard = history.filter((s) => s.hard && s.startedAt <= now);
  const lastHard = hard.reduce<number | null>(
    (latest, s) => (latest == null || s.startedAt > latest ? s.startedAt : latest),
    null
  );
  const hardThisWeek = hard.filter((s) => s.startedAt >= now - 7 * DAY_MS).length;
  return {
    newUser,
    maxSessionMinutes: newUser
      ? NEW_USER_MAX_SECONDS / 60
      : longest > 0
        ? Math.round((longest * SESSION_LENGTH_HEADROOM) / 60)
        : null,
    hardSessionsLast7Days: hardThisWeek,
    hardAllowedToday:
      !newUser &&
      hardThisWeek < HARD_SESSIONS_IN_7_DAYS &&
      (lastHard == null || now - lastHard >= 48 * 60 * 60 * 1000),
    remainingWeeklyMinutes:
      !newUser && average > 0
        ? Math.max(0, Math.round((average * WEEKLY_TIME_HEADROOM - week) / 60))
        : null,
  };
}

/** Goals, bands, recent paddleerg history and today's allowed load. No names, IDs or samples. */
export async function loadWorkoutBuildContext(
  userId: string,
  feeling: Feeling = 'good',
  now = Date.now(),
  otherTraining: OtherTraining = 'none'
): Promise<WorkoutBuildContext> {
  const store = getAccountStore();
  const [profileDoc, settingsDoc, trainingDoc, goalText, recent, baselineDoc] = await Promise.all([
    store.getJsonDocument(userId, PROFILE_KEY),
    store.getJsonDocument(userId, SETTINGS_KEY),
    store.getJsonDocument(userId, TRAINING_KEY),
    readGoalText(userId),
    listRecent(userId, now),
    store.getJsonDocument(userId, BASELINE_KEY),
  ]);
  const goals = goalText.text ? { text: goalText.text } : null;
  const settings = settingsDoc?.data as { stravaSportType?: unknown } | undefined;
  const sport = asSport(settings?.stravaSportType);
  const baselineState = baselineDoc?.data as Partial<BaselineState> | undefined;
  const baselineSport: BaselineSport = isBaselineSport(sport) ? sport : 'StandUpPaddling';
  const baseline = baselineState?.baselines?.[baselineSport] ?? null;
  const threshold = baseline ? thresholdPaceOf(baseline) : readThreshold(trainingDoc?.data, sport);
  const baselineHard = new Set((baselineState?.hard ?? []).map((h) => h.workoutId));
  const maxHr = readMaxHr(profileDoc?.data);
  const profile = (profileDoc?.data as { profile?: { birthYear?: unknown } } | undefined)?.profile;
  const history: LoadHistorySession[] = recent.map((workout) => ({
    startedAt: workout.summary.startedAt,
    activeSeconds: workout.summary.activeSeconds,
    distanceMeters: workout.summary.distanceMeters,
    hard: baselineHard.has(workout.id) || isHardSession(workout, maxHr.bpm),
  }));
  const best = bestPaces(recent);
  if (baseline && baseline.protocol === 'standard' && !baseline.cautious) {
    // Extend the 4-minute result to durations the athlete has not recorded yet.
    for (const duration of BEST_EFFORT_DURATIONS) {
      const speed =
        duration <= 240 ? baseline.referenceSpeed : baseline.thresholdSpeed * (1 + 40 / duration);
      const pace = Math.round(500 / speed);
      if (best[duration] == null || pace < best[duration]!) best[duration] = pace;
    }
  }
  const load: LoadContext = {
    now,
    history,
    bestPaceSecondsPer500m: best,
    thresholdPaceSecondsPer500m: threshold,
    usualStrokeRateSpm: usualStrokeRateSpm(recent.map((workout) => workout.summary.averageStrokeRateSpm)),
    feeling,
    otherTraining,
  };
  return {
    sport,
    load,
    model: {
      goals,
      bands: {
        sport,
        thresholdPaceSecondsPer500m: threshold,
        paceBands: threshold
          ? [
              { name: 'easy', fromShare: 0.8, toShare: 0.9 },
              { name: 'steady', fromShare: 0.9, toShare: 0.96 },
              { name: 'threshold', fromShare: 0.96, toShare: 1.02 },
              { name: 'hard', fromShare: 1.02, toShare: 1.1 },
            ]
          : [],
        maxHeartRateBpm: maxHr.bpm,
        maxHeartRateSource: maxHr.source,
      },
      ageRange: ageRangeFromBirthYear(profile?.birthYear),
      recentTraining: recent.slice(0, 12).map((workout) => ({
        daysAgo: Math.max(0, Math.round((now - workout.summary.startedAt) / DAY_MS)),
        activeMinutes: Math.round(workout.summary.activeSeconds / 60),
        distanceMeters: workout.summary.distanceMeters,
        hard: baselineHard.has(workout.id) || isHardSession(workout, maxHr.bpm),
        sport: workout.summary.sportType,
      })),
      allowedLoad: allowedLoad(history, now),
      feeling,
      baseline: baseline
        ? {
            sport: baseline.sport,
            test:
              baseline.protocol === 'beginner' ? 'gentle submaximal test' : '4-minute best effort',
            daysAgo: Math.max(0, Math.floor((now - baseline.testedAt) / DAY_MS)),
            retestInDays: Math.max(0, Math.ceil((nextRetestAt(baseline) - now) / DAY_MS)),
            provisional: baseline.provisional,
            targets: allBaselineTargets(baseline),
            recentAdjustments: (baselineState?.history?.[baselineSport] ?? [])
              .slice(-3)
              .map((h) => h.reason),
            recentFeedback: (baselineState?.training ?? [])
              .filter((w) => w.sport === baselineSport && w.feedback != null)
              .slice(-5)
              .map((w) => ({
                daysAgo: Math.max(0, Math.floor((now - w.startedAt) / DAY_MS)),
                feedback: w.feedback,
              })),
          }
        : null,
    },
  };
}

export function intensityForDraft(draft: AiWorkoutDraft, threshold: number | null) {
  return threshold == null ? draftIntensity(draft) : undefined;
}
