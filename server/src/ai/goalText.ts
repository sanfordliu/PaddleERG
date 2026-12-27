import { getAccountStore, GOALS_KEY, GOAL_TEXT_KEY } from '../account/store';
import { readConfirmedGoals } from './known';
import type { ConfirmedGoals } from './goalsSchema';

export const MAX_GOAL_TEXT = 4000;

const LABELS: { key: keyof ConfirmedGoals; label: string }[] = [
  { key: 'goal', label: 'Goal' },
  { key: 'targetDate', label: 'Date' },
  { key: 'daysPerWeek', label: 'Days per week' },
  { key: 'minutesPerSession', label: 'Minutes per session' },
  { key: 'experience', label: 'Experience' },
  { key: 'otherTraining', label: 'Other training' },
  { key: 'injuriesOrLimits', label: 'Injuries or limits' },
  { key: 'likedWorkouts', label: 'Workouts you like' },
  { key: 'dislikedWorkouts', label: 'Workouts you dislike' },
  { key: 'sport', label: 'Sport' },
];

/** Turns a saved structured goal into the free-form text the athlete now edits. */
export function formatConfirmedGoalsAsText(goals: ConfirmedGoals): string {
  return LABELS.flatMap(({ key, label }) => {
    const value = goals[key];
    if (value == null || value === '') return [];
    return [`${label}: ${value}`];
  }).join('\n');
}

export function normalizeGoalText(text: string): string {
  return text.replace(/\r\n/g, '\n').trim().slice(0, MAX_GOAL_TEXT);
}

function storedText(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const text = (data as { text?: unknown }).text;
  if (typeof text !== 'string') return null;
  const trimmed = normalizeGoalText(text);
  return trimmed || null;
}

export interface GoalTextState {
  text: string | null;
  version: number | null;
  updatedAt: number | null;
}

/** Reads free-form goal text, copying confirmed structured goals the first time. */
export async function readGoalText(userId: string): Promise<GoalTextState> {
  const store = getAccountStore();
  const textDoc = await store.getJsonDocument(userId, GOAL_TEXT_KEY);
  const existing = storedText(textDoc?.data);
  if (textDoc && existing != null) {
    return { text: existing, version: textDoc.version, updatedAt: textDoc.updatedAt };
  }
  if (textDoc && storedText(textDoc.data) == null && typeof (textDoc.data as { text?: unknown })?.text === 'string') {
    return { text: null, version: textDoc.version, updatedAt: textDoc.updatedAt };
  }

  const confirmedDoc = await store.getJsonDocument(userId, GOALS_KEY);
  const confirmed = readConfirmedGoals(confirmedDoc?.data);
  if (!confirmed) {
    return { text: null, version: textDoc?.version ?? null, updatedAt: textDoc?.updatedAt ?? null };
  }
  const text = formatConfirmedGoalsAsText(confirmed);
  try {
    const saved = await store.putJsonDocument(userId, GOAL_TEXT_KEY, { text }, textDoc?.version ?? null);
    return { text, version: saved.version, updatedAt: saved.updatedAt };
  } catch {
    const again = await store.getJsonDocument(userId, GOAL_TEXT_KEY);
    return {
      text: storedText(again?.data) ?? text,
      version: again?.version ?? null,
      updatedAt: again?.updatedAt ?? null,
    };
  }
}

export async function writeGoalText(
  userId: string,
  text: string,
  version: number | null
): Promise<GoalTextState> {
  const store = getAccountStore();
  const current = await store.getJsonDocument(userId, GOAL_TEXT_KEY);
  const saved = await store.putJsonDocument(
    userId,
    GOAL_TEXT_KEY,
    { text: normalizeGoalText(text) },
    version ?? current?.version ?? null
  );
  const stored = normalizeGoalText(text);
  return { text: stored || null, version: saved.version, updatedAt: saved.updatedAt };
}

/** Ranking still uses the free-form goal string. Structured minutes are no longer required. */
export function todayGoalsFromText(text: string | null) {
  if (!text) return null;
  return {
    goal: text,
    minutesPerSession: null,
    daysPerWeek: null,
    likedWorkouts: null,
    dislikedWorkouts: null,
  };
}
