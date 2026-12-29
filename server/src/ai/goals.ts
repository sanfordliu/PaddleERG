import { getAccountStore, SAFETY_KEY } from '../account/store';
import { readGoalText, writeGoalText } from './goalText';
import type { GoalTextBody } from './goalsSchema';
import { syncActivePlanGoal } from './plan';

export async function readGoalsState(userId: string) {
  const goalText = await readGoalText(userId);
  return {
    text: goalText.text,
    textVersion: goalText.version,
    textUpdatedAt: goalText.updatedAt,
  };
}

export async function saveGoalText(userId: string, body: GoalTextBody) {
  const written = await writeGoalText(userId, body.text, body.version ?? null);
  await syncActivePlanGoal(userId, written.text);
  return { text: written.text, version: written.version, updatedAt: written.updatedAt };
}

export async function readSafety(userId: string): Promise<{ acknowledged: boolean }> {
  const doc = await getAccountStore().getJsonDocument(userId, SAFETY_KEY);
  return { acknowledged: Boolean((doc?.data as { acknowledged?: unknown } | undefined)?.acknowledged) };
}

export async function putSafety(userId: string): Promise<{ acknowledged: boolean }> {
  const store = getAccountStore();
  const current = await store.getJsonDocument(userId, SAFETY_KEY);
  await store.putJsonDocument(userId, SAFETY_KEY, { acknowledged: true, at: Date.now() }, current?.version ?? null);
  return { acknowledged: true };
}
