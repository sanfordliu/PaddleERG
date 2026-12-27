import { getAccountStore, GOAL_TEXT_KEY } from '../account/store';

export const MAX_GOAL_TEXT = 4000;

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

/** Reads the free-form goal text saved on the account. */
export async function readGoalText(userId: string): Promise<GoalTextState> {
  const store = getAccountStore();
  const textDoc = await store.getJsonDocument(userId, GOAL_TEXT_KEY);
  if (!textDoc) return { text: null, version: null, updatedAt: null };
  return {
    text: storedText(textDoc.data),
    version: textDoc.version,
    updatedAt: textDoc.updatedAt,
  };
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

/** Ranking still uses the free-form goal string. */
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
