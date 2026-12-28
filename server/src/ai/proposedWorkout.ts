import { workoutTotals, type StructuredWorkout } from '@paddleerg/shared';
import { AccountError } from '../account/errors';
import { getAccountStore, PROPOSED_WORKOUT_KEY } from '../account/store';
import {
  persistLibraryWorkout,
  prepareLibraryWorkout,
  type LibraryWorkoutAi,
} from '../mcp/tools';

export interface ProposedWorkoutView {
  id: string;
  name: string;
  why: string | null;
  workout: StructuredWorkout;
  thresholdPaceSecondsPer500m: number | null;
}

interface StoredProposedWorkout {
  workout: StructuredWorkout;
  ai: LibraryWorkoutAi | null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function viewOf(stored: StoredProposedWorkout): ProposedWorkoutView {
  return {
    id: stored.workout.id,
    name: stored.workout.name,
    why: stored.ai?.draft.why ?? null,
    workout: stored.workout,
    thresholdPaceSecondsPer500m: stored.ai?.thresholdPaceSecondsPer500m ?? null,
  };
}

function storedProposed(data: unknown): StoredProposedWorkout | null {
  const raw = asRecord(data);
  if (!raw.workout || typeof raw.workout !== 'object') return null;
  const workout = raw.workout as StructuredWorkout;
  if (typeof workout.id !== 'string' || typeof workout.name !== 'string') return null;
  const ai = raw.ai && typeof raw.ai === 'object' ? (raw.ai as LibraryWorkoutAi) : null;
  return { workout, ai };
}

async function readStored(
  userId: string
): Promise<{ proposed: StoredProposedWorkout; version: number } | null> {
  const doc = await getAccountStore().getJsonDocument(userId, PROPOSED_WORKOUT_KEY);
  if (!doc) return null;
  const proposed = storedProposed(doc.data);
  if (!proposed) return null;
  return { proposed, version: doc.version };
}

/** Converts a draft and holds it until the athlete saves. The library is not written. */
export async function proposeWorkout(
  userId: string,
  input: unknown,
  options: { athleteChosenDuration?: boolean } = {}
): Promise<ProposedWorkoutView> {
  const prepared = await prepareLibraryWorkout(userId, asRecord(input), options);
  const current = await readStored(userId);
  const stored: StoredProposedWorkout = { workout: prepared.workout, ai: prepared.ai };
  await getAccountStore().putJsonDocument(userId, PROPOSED_WORKOUT_KEY, stored, current?.version ?? null);
  return viewOf(stored);
}

/** The workout currently waiting for the athlete to save it. */
export async function readProposedWorkoutForCoach(userId: string) {
  const current = await readStored(userId);
  if (!current) return null;
  const { workout, ai } = current.proposed;
  return {
    status: 'proposed, not saved',
    name: workout.name,
    totalSeconds: workoutTotals(workout).seconds,
    ...(ai ? { draft: ai.draft } : { blocks: workout.blocks }),
  };
}

/** Writes the proposed workout to the library, then clears the proposal. */
export async function saveProposedWorkout(
  userId: string
): Promise<{ id: string; workout: StructuredWorkout; ai: LibraryWorkoutAi | null }> {
  const current = await readStored(userId);
  if (!current) throw new AccountError(404, 'not_found', 'There is no workout to save');
  const saved = await persistLibraryWorkout(userId, current.proposed);
  await getAccountStore().deleteDocument(userId, PROPOSED_WORKOUT_KEY);
  return saved;
}
