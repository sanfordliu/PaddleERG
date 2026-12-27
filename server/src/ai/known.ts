import { getAccountStore, PROFILE_KEY, SETTINGS_KEY } from '../account/store';
import {
  EMPTY_GOALS,
  confirmedGoals,
  type ConfirmedGoals,
  type GoalDraft,
  type KnownGoalContext,
} from './goalsSchema';

const SPORTS = new Set(['StandUpPaddling', 'Rowing', 'Canoeing', 'Kayaking']);
const LEVELS = new Set(['beginner', 'intermediate', 'advanced']);

export function ageRangeFromBirthYear(birthYear: unknown, now = new Date()): KnownGoalContext['ageRange'] {
  if (typeof birthYear !== 'number' || !Number.isInteger(birthYear)) return null;
  const age = now.getFullYear() - birthYear;
  if (age < 0 || age > 120) return null;
  if (age < 20) return 'under-20';
  if (age < 30) return '20-29';
  if (age < 40) return '30-39';
  if (age < 50) return '40-49';
  if (age < 60) return '50-59';
  if (age < 70) return '60-69';
  return '70-plus';
}

function asSport(value: unknown): KnownGoalContext['sport'] {
  return typeof value === 'string' && SPORTS.has(value) ? (value as KnownGoalContext['sport']) : null;
}

function asExperience(value: unknown): KnownGoalContext['experience'] {
  return typeof value === 'string' && LEVELS.has(value)
    ? (value as KnownGoalContext['experience'])
    : null;
}

export function readConfirmedGoals(data: unknown): ConfirmedGoals | null {
  const parsed = confirmedGoals.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export function readDraft(data: unknown): GoalDraft {
  if (!data || typeof data !== 'object') return { ...EMPTY_GOALS };
  return { ...EMPTY_GOALS, ...(data as GoalDraft) };
}

/** Facts the conversation may skip. Birth year, names and Strava IDs stay out. */
export async function loadKnownGoalContext(userId: string): Promise<KnownGoalContext> {
  const store = getAccountStore();
  const [profileDoc, settingsDoc, listed] = await Promise.all([
    store.getJsonDocument(userId, PROFILE_KEY),
    store.getJsonDocument(userId, SETTINGS_KEY),
    store.listWorkouts(userId, 50),
  ]);
  const profile = (profileDoc?.data as { profile?: { birthYear?: unknown; fitnessLevel?: unknown } } | undefined)
    ?.profile;
  const settings = settingsDoc?.data as { stravaSportType?: unknown } | undefined;
  const recentPaddleErgWorkouts = listed.workouts.filter(
    (workout) => workout.summary.source === 'paddleerg'
  ).length;
  return {
    sport: asSport(settings?.stravaSportType),
    experience: asExperience(profile?.fitnessLevel),
    ageRange: ageRangeFromBirthYear(profile?.birthYear),
    recentPaddleErgWorkouts,
    confirmed: null,
  };
}
