import { accountApi } from '@/src/account/api';
import { isDeleted } from '@/src/account/historyStore';
import { usePendingStore } from '@/src/account/pendingStore';
import type { AccountWorkout } from '@/src/account/types';
import { EFFORT_WINDOW_DAYS } from '@/src/metrics/trainingBands';
import { useTrainingStore } from '@/src/store/trainingStore';
import { useWorkoutStore } from '@/src/store/workoutStore';

const PAGE = 50;
/** A new device reads everything, up to this many pages. */
const MAX_PAGES = 20;

let synced: string | null = null;

/**
 * Makes the user's bands match the workouts in their account: adds those from other devices, and
 * forgets those deleted there. Runs once per visit for each user.
 */
export async function syncBands(userId: string): Promise<void> {
  if (synced === userId) return;
  synced = userId;
  const training = useTrainingStore.getState();
  // Taken before asking, so a workout that is saved or sent meanwhile does not look deleted.
  const before = training.efforts;
  const notInAccount = new Set([
    ...usePendingStore.getState().pending.map((p) => p.id),
    ...useWorkoutStore.getState().savedWorkouts.map((w) => w.id),
  ]);
  const since = before.length ? Date.now() - EFFORT_WINDOW_DAYS * 86_400_000 : 0;

  const workouts: AccountWorkout[] = [];
  let cursor: string | null = null;
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const answer = await accountApi.list(userId, cursor, PAGE);
      workouts.push(...answer.workouts);
      cursor = answer.cursor;
      const oldest = workouts[workouts.length - 1];
      if (!cursor || !oldest || oldest.summary.startedAt < since) break;
    }
  } catch {
    synced = null;
    return;
  }

  const counted = workouts.filter((w) => !w.excludedFromBands && !isDeleted(w.id));
  const ids = new Set(counted.map((w) => w.id));
  // Older ones were not read, so nothing is known about them.
  const readFrom = cursor ? workouts[workouts.length - 1].summary.startedAt : -Infinity;
  const gone = before.filter(
    (e) => e.endedAt > readFrom && !ids.has(e.id) && !notInAccount.has(e.id)
  );
  training.removeWorkouts(
    gone.map((e) => e.id),
    userId
  );
  training.addEfforts(
    counted.flatMap((w) => (w.calculated?.effort ? [w.calculated.effort] : [])),
    userId
  );
}
