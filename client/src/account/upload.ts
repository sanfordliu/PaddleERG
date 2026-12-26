import { AccountRequestError, accountApi } from '@/src/account/api';
import { sampleChunk, toUpload, uploadSamples } from '@/src/account/record';
import type { SavedWorkout } from '@/src/store/workoutRecord';

const MAX_RESTARTS = 3;
const MAX_WAITS = 5;

/** A large import passes the server's limit per minute, so wait for the next minute and go on. */
async function patiently<T>(send: () => Promise<T>): Promise<T> {
  for (let waits = 0; ; waits++) {
    try {
      return await send();
    } catch (e) {
      const waitMs = e instanceof AccountRequestError ? e.waitMs : null;
      if (waitMs == null || waits >= MAX_WAITS) throw e;
      await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 65_000)));
    }
  }
}

/**
 * Saves a workout to the account. Returns only after the server confirms that all of it is stored.
 * Safe to repeat after any failure: the server continues where it stopped and never makes a copy.
 */
export async function uploadWorkout(
  userId: string,
  workout: SavedWorkout,
  onProgress: (share: number) => void
): Promise<void> {
  const { id } = workout;
  const upload = toUpload(workout);
  const samples = uploadSamples(workout);
  for (let attempt = 1; ; attempt++) {
    try {
      const started = await patiently(() => accountApi.start(userId, id, upload));
      if (started.status === 'complete') return;
      const { uploadId, samplesPerChunk, missingChunks } = started;
      const total = Math.ceil(samples.length / samplesPerChunk);
      let left = missingChunks.length;
      for (const index of missingChunks) {
        onProgress((total - left) / (total + 1));
        const chunk = sampleChunk(samples, index, samplesPerChunk);
        await patiently(() => accountApi.putSamples(userId, id, index, uploadId, chunk));
        left -= 1;
      }
      onProgress(total / (total + 1));
      await patiently(() => accountApi.complete(userId, id, uploadId));
      return;
    } catch (e) {
      // Not found means it was deleted meanwhile, so starting again would bring it back.
      if (!(e instanceof AccountRequestError) || e.kind !== 'restart') throw e;
      if (attempt >= MAX_RESTARTS) throw new AccountRequestError('retry', e.message);
    }
  }
}
