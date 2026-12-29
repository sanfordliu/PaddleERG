import { randomUUID } from 'crypto';
import { gunzipSync, gzipSync } from 'zlib';
import {
  DynamoDBClient,
  TransactionCanceledException,
  TransactionConflictException,
} from '@aws-sdk/client-dynamodb';
import { fromTemporaryCredentials } from '@aws-sdk/credential-providers';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type QueryCommandInput,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { ACCOUNT_LIMITS, getDataConfig, type DataConfig } from './config';
import { AccountError } from './errors';
import {
  chunkCount,
  chunkLength,
  decodeSamples,
  encodeSamples,
  SAMPLES_PER_CHUNK,
  type SampleChunk,
} from './samples';
import { openUserPayload, sealUserPayload } from './crypto';
import { getTableBudget, withTableBudget } from './tableBudget';
import type { WorkoutChanges, WorkoutUpload } from './schema';

/**
 * One table. Every item belongs to one user: `pk` is `USER#<Cognito user ID>`.
 *
 *   sk                        item
 *   WORKOUT#<id>              Summary, editable fields and upload state. Small, so lists are cheap.
 *   DETAIL#<id>#<upload>      Planned workout, step results, pauses and bands. Compressed.
 *   SAMPLES#<id>#<upload>#<n> 10 minutes of samples. Compressed.
 *   PARTS#<id>#<upload>       Which chunks are stored, so checking an upload never reads them.
 *   USAGE                     Totals for the per-user limits, and the marker for a full delete.
 *   AI#prefs                  Whether the user turned AI explanations on.
 *   AIDAY#<YYYY-MM-DD>        AI calls used that UTC day.
 *   AIUSE#<YYYY-MM>           AI spend that UTC month, in micros.
 *   AILOCK                    One in-flight AI call, with an expiry.
 *   GOALS#text                Free-form goal text.
 *   GOALS#plan                The active workout plan with drafts. Code sets paces from the current threshold.
 *   GOALS#plans               Index of saved plans and which one is active.
 *   GOALS#plan#<id>           One saved plan. The active plan is also mirrored at GOALS#plan.
 *   GOALS#proposal            An unsaved new-plan draft. Accepting it adds a saved plan.
 *   GOALS#proposed-workout    One proposed library workout, saved only after the athlete taps Save.
 *   SAFETY#prefs              Whether the athlete acknowledged the safety notice.
 *
 * App-wide AI spend uses pk `APP#ai` and sk `SPEND#<YYYY-MM>`. It is not user data.
 *
 * Keys hold the upload ID so that a slow delete of old data can never remove a newer upload.
 *
 * `listKey` orders the byListKey index. It is `DONE#<start>#<id>` once a workout is complete and
 * `OPEN#<time>#<id>` before that, so an unfinished upload cannot appear in history.
 *
 * New kinds of item need only a new `sk` prefix. Export and full delete cover them already, but
 * their writes must also fail while `USAGE.deletingAt` is set.
 */
const INDEX = 'byListKey';
const USAGE = 'USAGE';
const DONE = 'DONE#';
const OPEN = 'OPEN#';

const userKey = (userId: string) => `USER#${userId}`;
const workoutKey = (id: string) => `WORKOUT#${id}`;
const detailKey = (id: string, uploadId: string) => `DETAIL#${id}#${uploadId}`;
const samplesKey = (id: string, uploadId: string, index: number) =>
  `SAMPLES#${id}#${uploadId}#${String(index).padStart(4, '0')}`;
const partsKey = (id: string, uploadId: string) => `PARTS#${id}#${uploadId}`;
export const SETTINGS_KEY = 'SETTINGS#prefs';
export const PROFILE_KEY = 'PROFILE#athlete';
export const LAYOUT_KEY = 'LAYOUT#tiles';
export const TRAINING_KEY = 'TRAINING#state';
export const BASELINE_KEY = 'TRAINING#baseline';
export const STRAVA_KEY = 'STRAVA#tokens';
export const SESSION_GSI_PK = (sid: string) => `SESS#${sid}`;
export const SESSION_GSI_SK = 'v1';
export const sessionUserKey = (sid: string) => `SESSION#${sid}`;
export const libraryKey = (id: string) => `LIBRARY#${id}`;
export const bandChangeKey = (kind: string, at: number) =>
  `BANDCHG#${kind}#${String(at).padStart(13, '0')}`;
export const AI_PREFS_KEY = 'AI#prefs';
export const GOAL_TEXT_KEY = 'GOALS#text';
export const GOAL_PLAN_KEY = 'GOALS#plan';
export const GOAL_PLANS_KEY = 'GOALS#plans';
export const GOAL_PROPOSAL_KEY = 'GOALS#proposal';
export const goalPlanDocumentKey = (id: string) => `GOALS#plan#${id}`;
export const PROPOSED_WORKOUT_KEY = 'GOALS#proposed-workout';
export const MCP_PREFS_KEY = 'MCP#prefs';
export const mcpTokenPk = (hash: string) => `MCPTOKEN#${hash}`;
export const SAFETY_KEY = 'SAFETY#prefs';
export const AI_LOCK_KEY = 'AILOCK';
export const aiDayKey = (day: string) => `AIDAY#${day}`;
export const aiMonthKey = (month: string) => `AIUSE#${month}`;
export const APP_AI_PK = 'APP#ai';
export const appSpendKey = (month: string) => `SPEND#${month}`;
const listKey = (state: string, time: number, id: string) =>
  `${state}${String(time).padStart(13, '0')}#${id}`;

const pack = (value: unknown) => gzipSync(JSON.stringify(value));
const unpack = (data: Uint8Array): unknown => JSON.parse(gunzipSync(data).toString('utf8'));

type State = 'pending' | 'complete' | 'deleting';

interface WorkoutItem {
  id: string;
  state: State;
  uploadId: string;
  sampleCount: number;
  summary: WorkoutUpload['summary'];
  effortRating: number | null;
  notes: string | null;
  excludedFromBands: boolean;
  /** JSON text, because DynamoDB numbers cannot hold every value JavaScript can. */
  calculated: string | null;
  savedAt?: number;
}

export interface SavedWorkoutSummary extends Omit<WorkoutUpload, 'detail'> {
  id: string;
  savedAt: number | null;
  sampleChunks: number;
}

export type UploadStatus =
  | { status: 'complete' }
  | {
      status: 'pending';
      uploadId: string;
      samplesPerChunk: number;
      missingChunks: number[];
    };

export interface AccountUsage {
  workouts: number;
  samples: number;
  deleting: boolean;
}

interface QueryOptions {
  prefix?: string;
  keysOnly?: boolean;
  /** At most one page of 1 MB a second, at half price. May miss changes from the last second. */
  slowly?: boolean;
}

interface UploadParts {
  data: string[];
  records: string[];
}

type TransactItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

const notFound = () => new AccountError(404, 'not_found', 'Workout not found');
const staleUpload = () =>
  new AccountError(409, 'stale_upload', 'This upload was replaced. Start saving the workout again');
const busy = () => new AccountError(503, 'busy', 'Storage is busy. Try again soon');
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const RETRY_REASONS = new Set([
  'TransactionConflict',
  'ThrottlingError',
  'ProvisionedThroughputExceeded',
]);
const ATTEMPTS = 6;
const backoff = (attempt: number) => wait(2 ** attempt * 25 * (0.5 + Math.random() / 2));

function toSummary(item: WorkoutItem): SavedWorkoutSummary {
  const { id, sampleCount, summary, effortRating, notes, excludedFromBands, calculated } = item;
  return {
    id,
    summary,
    effortRating,
    notes,
    excludedFromBands,
    calculated: calculated == null ? null : JSON.parse(calculated),
    sampleCount,
    sampleChunks: chunkCount(sampleCount),
    savedAt: item.savedAt ?? null,
  };
}

/** Every method takes the verified user ID first and can reach only that user's items. */
export class AccountStore {
  constructor(
    private readonly db: DynamoDBDocumentClient,
    private readonly table: string
  ) {}

  /** Creates or continues an upload. Repeating it with the same ID never makes a second workout. */
  async startUpload(userId: string, id: string, upload: WorkoutUpload): Promise<UploadStatus> {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const existing = await this.getItem(userId, id);
      if (existing?.state === 'deleting') {
        await this.finishDelete(userId, existing);
        continue;
      }
      const sameWorkout =
        existing?.summary.startedAt === upload.summary.startedAt &&
        existing.summary.endedAt === upload.summary.endedAt &&
        existing.sampleCount === upload.sampleCount;
      if (existing?.state === 'complete') {
        if (sameWorkout) return { status: 'complete' };
        throw new AccountError(409, 'workout_conflict', 'A different workout already has this ID');
      }

      const uploadId = existing && sameWorkout ? existing.uploadId : randomUUID();
      const { detail, calculated, ...fields } = upload;
      const item: WorkoutItem = {
        id,
        state: 'pending',
        uploadId,
        ...fields,
        calculated: calculated && JSON.stringify(calculated),
      };
      const addedSamples = upload.sampleCount - (existing?.sampleCount ?? 0);
      const failed = await this.transact([
        {
          Put: {
            TableName: this.table,
            Item: {
              ...item,
              pk: userKey(userId),
              sk: workoutKey(id),
              listKey: listKey(OPEN, Date.now(), id),
            },
            ...(existing
              ? {
                  ConditionExpression: '#state = :pending AND uploadId = :previous',
                  ExpressionAttributeNames: { '#state': 'state' },
                  ExpressionAttributeValues: {
                    ':pending': 'pending',
                    ':previous': existing.uploadId,
                  },
                }
              : { ConditionExpression: 'attribute_not_exists(pk)' }),
          },
        },
        {
          Update: {
            TableName: this.table,
            Key: { pk: userKey(userId), sk: USAGE },
            UpdateExpression: 'ADD workouts :workouts, samples :samples',
            ConditionExpression:
              'attribute_not_exists(deletingAt) AND (attribute_not_exists(workouts) OR (workouts <= :maxWorkouts AND samples <= :maxSamples))',
            ExpressionAttributeValues: {
              ':workouts': existing ? 0 : 1,
              ':samples': addedSamples,
              ':maxWorkouts': ACCOUNT_LIMITS.workouts - (existing ? 0 : 1),
              ':maxSamples': ACCOUNT_LIMITS.samples - addedSamples,
            },
          },
        },
        {
          Put: {
            TableName: this.table,
            Item: { pk: userKey(userId), sk: detailKey(id, uploadId), data: pack(detail) },
          },
        },
      ]);
      if (failed?.[1]) {
        if ((await this.usage(userId)).deleting) {
          throw new AccountError(409, 'account_deleting', 'Your data is still being deleted');
        }
        throw new AccountError(409, 'quota_exceeded', 'Your account has reached its storage limit');
      }
      if (failed) continue;

      // Done now, not when the upload completes, because usage no longer counts the old one.
      if (existing && !sameWorkout) await this.deleteOtherUploads(userId, id, uploadId);
      return {
        status: 'pending',
        uploadId,
        samplesPerChunk: SAMPLES_PER_CHUNK,
        missingChunks: await this.missingChunks(userId, item),
      };
    }
    throw busy();
  }

  async putSamples(
    userId: string,
    id: string,
    uploadId: string,
    index: number,
    samples: SampleChunk
  ): Promise<void> {
    const item = await this.getItem(userId, id);
    if (!item || item.state === 'deleting') throw notFound();
    if (item.uploadId !== uploadId) throw staleUpload();
    if (item.state === 'complete') return;
    if (index >= chunkCount(item.sampleCount)) {
      throw new AccountError(400, 'invalid_request', 'No such sample chunk');
    }
    const expected = chunkLength(item.sampleCount, index);
    if (samples.t.length !== expected) {
      throw new AccountError(400, 'invalid_request', `This chunk must have ${expected} samples`);
    }
    const failed = await this.transact([
      {
        // Ties the chunk to a live upload, so none can be left behind by a delete.
        ConditionCheck: {
          TableName: this.table,
          Key: { pk: userKey(userId), sk: workoutKey(id) },
          ConditionExpression: '#state = :pending AND uploadId = :uploadId',
          ExpressionAttributeNames: { '#state': 'state' },
          ExpressionAttributeValues: { ':pending': 'pending', ':uploadId': uploadId },
        },
      },
      {
        Put: {
          TableName: this.table,
          Item: {
            pk: userKey(userId),
            sk: samplesKey(id, uploadId, index),
            data: encodeSamples(samples),
          },
        },
      },
      {
        Update: {
          TableName: this.table,
          Key: { pk: userKey(userId), sk: partsKey(id, uploadId) },
          UpdateExpression: 'ADD chunks :index',
          ExpressionAttributeValues: { ':index': new Set([index]) },
        },
      },
    ]);
    if (!failed) return;
    const now = await this.getItem(userId, id);
    if (now?.state !== 'complete' || now.uploadId !== uploadId) throw staleUpload();
  }

  /** The only step that makes a workout visible, and only when every chunk is stored. */
  async completeUpload(userId: string, id: string, uploadId: string): Promise<void> {
    const item = await this.getItem(userId, id);
    if (!item || item.state === 'deleting') throw notFound();
    if (item.uploadId !== uploadId) throw staleUpload();
    if (item.state === 'complete') return;

    const missing = await this.missingChunks(userId, item);
    if (missing.length > 0) {
      throw new AccountError(409, 'missing_samples', 'Some samples have not been saved yet', {
        missingChunks: missing,
      });
    }
    const failed = await this.transact([
      {
        Update: {
          TableName: this.table,
          Key: { pk: userKey(userId), sk: workoutKey(id) },
          UpdateExpression: 'SET #state = :complete, listKey = :listKey, savedAt = :now',
          ConditionExpression: '#state = :pending AND uploadId = :uploadId',
          ExpressionAttributeNames: { '#state': 'state' },
          ExpressionAttributeValues: {
            ':pending': 'pending',
            ':complete': 'complete',
            ':uploadId': uploadId,
            ':listKey': listKey(DONE, item.summary.startedAt, id),
            ':now': Date.now(),
          },
        },
      },
    ]);
    if (!failed) {
      await this.deleteOtherUploads(userId, id, uploadId);
      return;
    }
    const now = await this.getItem(userId, id);
    if (now?.state !== 'complete' || now.uploadId !== uploadId) throw staleUpload();
  }

  /** Newest first. The cursor holds no user ID, so it is useless on another account. */
  async listWorkouts(
    userId: string,
    limit: number,
    cursor?: string
  ): Promise<{ workouts: SavedWorkoutSummary[]; cursor: string | null }> {
    const [time, cursorId] = cursor?.split('.') ?? [];
    const page = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        IndexName: INDEX,
        KeyConditionExpression: 'pk = :pk AND begins_with(listKey, :done)',
        ExpressionAttributeValues: { ':pk': userKey(userId), ':done': DONE },
        ConsistentRead: true,
        ScanIndexForward: false,
        Limit: limit,
        ...(cursorId && {
          ExclusiveStartKey: {
            pk: userKey(userId),
            sk: workoutKey(cursorId),
            listKey: listKey(DONE, Number(time), cursorId),
          },
        }),
      })
    );
    const items = (page.Items ?? []) as (WorkoutItem & { listKey: string })[];
    const last = page.LastEvaluatedKey?.listKey as string | undefined;
    return {
      workouts: items.map(toSummary),
      cursor: last ? last.slice(DONE.length).replace('#', '.') : null,
    };
  }

  async getWorkout(userId: string, id: string) {
    const item = await this.requireComplete(userId, id);
    return { ...toSummary(item), detail: await this.getDetail(userId, item) };
  }

  async getSamples(userId: string, id: string, index: number): Promise<SampleChunk> {
    const item = await this.requireComplete(userId, id);
    const { Item } = await this.db.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk: userKey(userId), sk: samplesKey(id, item.uploadId, index) },
        ConsistentRead: true,
      })
    );
    if (!Item) throw new AccountError(404, 'not_found', 'No such sample chunk');
    return decodeSamples(Item.data as Uint8Array);
  }

  async updateWorkout(
    userId: string,
    id: string,
    changes: WorkoutChanges
  ): Promise<SavedWorkoutSummary> {
    const { sportType, ...rest } = changes;
    const sets: string[] = [];
    const names: Record<string, string> = { '#state': 'state' };
    const values: Record<string, unknown> = { ':complete': 'complete' };
    for (const [name, value] of Object.entries(rest)) {
      sets.push(`${name} = :${name}`);
      values[`:${name}`] = name === 'calculated' && value ? JSON.stringify(value) : value;
    }
    if (sportType !== undefined) {
      sets.push('#summary.sportType = :sportType');
      names['#summary'] = 'summary';
      values[':sportType'] = sportType;
    }
    const failed = await this.transact([
      {
        Update: {
          TableName: this.table,
          Key: { pk: userKey(userId), sk: workoutKey(id) },
          UpdateExpression: `SET ${sets.join(', ')}`,
          ConditionExpression: '#state = :complete',
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        },
      },
    ]);
    if (failed) throw notFound();
    return toSummary(await this.requireComplete(userId, id));
  }

  /** Safe to repeat. A workout stops being visible before any of its data is removed. */
  async deleteWorkout(userId: string, id: string): Promise<void> {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const item = await this.getItem(userId, id);
      if (!item) return;
      if (item.state === 'deleting' || (await this.markDeleting(userId, item))) {
        await this.finishDelete(userId, item);
        return;
      }
    }
    throw busy();
  }

  /** Removes a few uploads that were never finished, and deletes that were interrupted. */
  async cleanUpOpenUploads(userId: string, now = Date.now()): Promise<void> {
    const cutoff = now - ACCOUNT_LIMITS.openUploadDays * 86_400_000;
    const { Items = [] } = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        IndexName: INDEX,
        KeyConditionExpression: 'pk = :pk AND listKey BETWEEN :from AND :to',
        ExpressionAttributeValues: {
          ':pk': userKey(userId),
          ':from': OPEN,
          ':to': listKey(OPEN, cutoff, ''),
        },
        Limit: 3,
      })
    );
    for (const item of Items as WorkoutItem[]) {
      if (item.state === 'deleting' || (await this.markDeleting(userId, item))) {
        await this.finishDelete(userId, item);
      }
    }
  }

  async usage(userId: string): Promise<AccountUsage> {
    const { Item } = await this.db.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk: userKey(userId), sk: USAGE },
        ConsistentRead: true,
      })
    );
    return {
      workouts: Item?.workouts ?? 0,
      samples: Item?.samples ?? 0,
      deleting: Item?.deletingAt != null,
    };
  }

  /**
   * Everything stored for the user, read once in key order. Slowed down so that a large account
   * leaves room for other users. Parts of one workout share its ID and upload ID.
   */
  async *exportAll(userId: string): AsyncGenerator<Record<string, unknown>> {
    for await (const { pk: _pk, sk, ...item } of this.queryAll(userId, { slowly: true })) {
      const [kind, workoutId, uploadId, index] = (sk as string).split('#');
      if (kind === 'PARTS') continue;
      if (kind === 'WORKOUT') {
        const workout = item as unknown as WorkoutItem;
        if (workout.state === 'deleting') continue;
        const complete = workout.state === 'complete';
        yield { type: 'workout', complete, uploadId: workout.uploadId, ...toSummary(workout) };
      } else if (kind === 'DETAIL') {
        yield { type: 'detail', workoutId, uploadId, detail: unpack(item.data as Uint8Array) };
      } else if (kind === 'SAMPLES') {
        const samples = decodeSamples(item.data as Uint8Array);
        yield { type: 'samples', workoutId, uploadId, index: Number(index), samples };
      } else if (kind === 'STRAVA' || kind === 'MCP') {
        continue;
      } else if (kind === 'SETTINGS' || kind === 'PROFILE' || kind === 'LAYOUT' || kind === 'TRAINING') {
        yield {
          type: kind.toLowerCase(),
          key: sk,
          version: item.version,
          updatedAt: item.updatedAt,
          data: unpack(item.data as Uint8Array),
        };
      } else if (kind === 'LIBRARY') {
        yield {
          type: 'library',
          workoutId: workoutId,
          version: item.version,
          updatedAt: item.updatedAt,
          data: unpack(item.data as Uint8Array),
        };
      } else if (kind === 'BANDCHG') {
        yield {
          type: 'band_change',
          kind: workoutId,
          at: Number(uploadId),
          version: item.version,
          data: unpack(item.data as Uint8Array),
        };
      } else if (kind === 'AI' || kind === 'AIUSE' || kind === 'AIDAY' || kind === 'AILOCK') {
        yield {
          type: 'ai',
          key: sk,
          version: item.version ?? null,
          updatedAt: item.updatedAt ?? null,
          data: item.data ? unpack(item.data as Uint8Array) : { ...item, pk: undefined, sk: undefined },
        };
      } else {
        yield { type: 'other', key: sk, ...item };
      }
    }
  }

  /**
   * Deletes every item the user has. Returns false when time runs out, and calling it again
   * continues. New saves are refused until it finishes, so nothing can slip in halfway.
   */
  async deleteEverything(userId: string, budgetMs = 20_000): Promise<boolean> {
    const deadline = Date.now() + budgetMs;
    const key = { TableName: this.table, Key: { pk: userKey(userId), sk: USAGE } };
    const { Attributes } = await this.db.send(
      new UpdateCommand({
        ...key,
        UpdateExpression: 'SET deletingAt = if_not_exists(deletingAt, :now)',
        ExpressionAttributeValues: { ':now': Date.now() },
        ReturnValues: 'ALL_NEW',
      })
    );
    // Checked with every batch. If another request finishes the delete first, this one stops
    // instead of removing workouts saved afterwards.
    const marker = Attributes?.deletingAt as number | undefined;
    const stillDeleting = async (): Promise<boolean> => {
      if (marker == null) return false;
      const { Item } = await this.db.send(
        new GetCommand({
          TableName: this.table,
          Key: { pk: userKey(userId), sk: USAGE },
          ConsistentRead: true,
        })
      );
      return Item?.deletingAt === marker;
    };
    const remove = async (keys: string[]) => {
      if (!(await stillDeleting())) return true;
      for (const sk of keys) {
        if (sk.startsWith('SESSION#')) {
          await this.deleteSessionToken(sk.slice('SESSION#'.length));
        }
        if (sk === MCP_PREFS_KEY) {
          const prefs = await this.getJsonDocument(userId, MCP_PREFS_KEY);
          const hash = (prefs?.data as { tokenHash?: unknown } | undefined)?.tokenHash;
          if (typeof hash === 'string' && hash) await this.deleteLookup(mcpTokenPk(hash), 'v1');
        }
      }
      await this.deleteKeys(userId, keys);
      return false;
    };

    // Workouts go first, so none is ever visible with some of its samples missing.
    for (const prefix of ['WORKOUT#', '']) {
      let batch: string[] = [];
      for await (const sk of this.queryKeys(userId, prefix)) {
        if (sk === USAGE) continue;
        batch.push(sk);
        if (batch.length < 25) continue;
        if (await remove(batch)) return true;
        batch = [];
        if (Date.now() > deadline) return false;
      }
      if (batch.length > 0) {
        if (await remove(batch)) return true;
        if (Date.now() > deadline) return false;
      }
    }
    if (!(await stillDeleting())) return true;
    try {
      await this.db.send(
        new DeleteCommand({
          ...key,
          ConditionExpression: 'deletingAt = :marker',
          ExpressionAttributeValues: { ':marker': marker },
        })
      );
    } catch (e) {
      if ((e as { name?: string }).name === 'ConditionalCheckFailedException') return true;
      throw e;
    }
    return true;
  }

  private async getItem(userId: string, id: string): Promise<WorkoutItem | null> {
    const { Item } = await this.db.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk: userKey(userId), sk: workoutKey(id) },
        ConsistentRead: true,
      })
    );
    return (Item as WorkoutItem | undefined) ?? null;
  }

  private async requireComplete(userId: string, id: string): Promise<WorkoutItem> {
    const item = await this.getItem(userId, id);
    if (item?.state !== 'complete') throw notFound();
    return item;
  }

  private async getDetail(
    userId: string,
    { id, uploadId }: Pick<WorkoutItem, 'id' | 'uploadId'>
  ): Promise<unknown> {
    const { Item } = await this.db.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk: userKey(userId), sk: detailKey(id, uploadId) },
        ConsistentRead: true,
      })
    );
    return Item ? unpack(Item.data as Uint8Array) : null;
  }

  private async missingChunks(
    userId: string,
    { id, uploadId, sampleCount }: Pick<WorkoutItem, 'id' | 'uploadId' | 'sampleCount'>
  ): Promise<number[]> {
    const { Item } = await this.db.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk: userKey(userId), sk: partsKey(id, uploadId) },
        ConsistentRead: true,
      })
    );
    const stored = Item?.chunks as Set<number> | undefined;
    return Array.from({ length: chunkCount(sampleCount) }, (_, i) => i).filter(
      (i) => !stored?.has(i)
    );
  }

  /** Removes what is left of uploads this one replaced. */
  private async deleteOtherUploads(userId: string, id: string, uploadId: string): Promise<void> {
    const parts = await this.uploadParts(userId, id, uploadId);
    if (parts.data.length + parts.records.length === 0) return;
    // Everything listed is older only if this upload is still the current one.
    if ((await this.getItem(userId, id))?.uploadId !== uploadId) return;
    await this.deleteParts(userId, parts);
  }

  /** Sample keys come from the records, because listing them would cost as much as reading them. */
  private async uploadParts(userId: string, id: string, except?: string): Promise<UploadParts> {
    const parts: UploadParts = { data: [], records: [] };
    for await (const sk of this.queryKeys(userId, `DETAIL#${id}#`)) {
      if (sk.split('#')[2] !== except) parts.data.push(sk);
    }
    for await (const { sk, chunks } of this.queryAll(userId, { prefix: `PARTS#${id}#` })) {
      const uploadId = (sk as string).split('#')[2];
      if (uploadId === except) continue;
      parts.records.push(sk as string);
      for (const index of chunks as Set<number>) parts.data.push(samplesKey(id, uploadId, index));
    }
    return parts;
  }

  /** Records go last, or an interrupted delete would leave samples that nothing lists. */
  private async deleteParts(userId: string, { data, records }: UploadParts): Promise<void> {
    await this.deleteKeys(userId, data);
    await this.deleteKeys(userId, records);
  }

  private async markDeleting(userId: string, item: WorkoutItem): Promise<boolean> {
    const failed = await this.transact([
      {
        Update: {
          TableName: this.table,
          Key: { pk: userKey(userId), sk: workoutKey(item.id) },
          UpdateExpression: 'SET #state = :deleting, listKey = :listKey',
          ConditionExpression: '#state = :state AND uploadId = :uploadId',
          ExpressionAttributeNames: { '#state': 'state' },
          ExpressionAttributeValues: {
            ':deleting': 'deleting',
            ':state': item.state,
            ':uploadId': item.uploadId,
            ':listKey': listKey(OPEN, 0, item.id),
          },
        },
      },
    ]);
    return !failed;
  }

  private async finishDelete(userId: string, item: WorkoutItem): Promise<void> {
    const parts = await this.uploadParts(userId, item.id);
    // Another request may have finished this delete, and a new upload may have begun since.
    const now = await this.getItem(userId, item.id);
    if (now?.state !== 'deleting' || now.uploadId !== item.uploadId) return;
    await this.deleteParts(userId, parts);
    await this.transact([
      {
        Delete: {
          TableName: this.table,
          Key: { pk: userKey(userId), sk: workoutKey(item.id) },
          ConditionExpression: '#state = :deleting AND uploadId = :uploadId',
          ExpressionAttributeNames: { '#state': 'state' },
          ExpressionAttributeValues: { ':deleting': 'deleting', ':uploadId': item.uploadId },
        },
      },
      {
        Update: {
          TableName: this.table,
          Key: { pk: userKey(userId), sk: USAGE },
          UpdateExpression: 'ADD workouts :workouts, samples :samples',
          ExpressionAttributeValues: { ':workouts': -1, ':samples': -item.sampleCount },
        },
      },
    ]);
  }

  private async *queryKeys(userId: string, prefix: string): AsyncGenerator<string> {
    for await (const { sk } of this.queryAll(userId, { prefix, keysOnly: true })) yield sk as string;
  }

  private async *queryAll(
    userId: string,
    { prefix = '', keysOnly = false, slowly = false }: QueryOptions
  ): AsyncGenerator<Record<string, unknown>> {
    const input: QueryCommandInput = {
      TableName: this.table,
      KeyConditionExpression: prefix ? 'pk = :pk AND begins_with(sk, :prefix)' : 'pk = :pk',
      ExpressionAttributeValues: { ':pk': userKey(userId), ...(prefix && { ':prefix': prefix }) },
      ...(keysOnly && { ProjectionExpression: 'sk' }),
      ConsistentRead: !slowly,
    };
    do {
      const page = await this.db.send(new QueryCommand(input));
      yield* page.Items ?? [];
      input.ExclusiveStartKey = page.LastEvaluatedKey;
      if (slowly && input.ExclusiveStartKey) await wait(1000);
    } while (input.ExclusiveStartKey);
  }

  private async deleteKeys(userId: string, keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 25) {
      let requests = keys
        .slice(i, i + 25)
        .map((sk) => ({ DeleteRequest: { Key: { pk: userKey(userId), sk } } }));
      for (let attempt = 0; requests.length > 0; attempt++) {
        if (attempt === ATTEMPTS) throw busy();
        if (attempt > 0) await backoff(attempt);
        const { UnprocessedItems } = await this.db.send(
          new BatchWriteCommand({ RequestItems: { [this.table]: requests } })
        );
        requests = (UnprocessedItems?.[this.table] ?? []) as typeof requests;
      }
    }
  }

  private async ensureWritable(userId: string): Promise<void> {
    const usage = await this.usage(userId);
    if (usage.deleting) {
      throw new AccountError(409, 'account_deleting', 'Your account is being deleted. Try again soon');
    }
  }

  async getJsonDocument(
    userId: string,
    sk: string,
  ): Promise<{ version: number; updatedAt: number; data: unknown } | null> {
    const { Item } = await this.db.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk: userKey(userId), sk },
        ConsistentRead: true,
      })
    );
    if (!Item?.data) return null;
    return {
      version: Number(Item.version ?? 1),
      updatedAt: Number(Item.updatedAt ?? 0),
      data: unpack(Item.data as Uint8Array),
    };
  }

  async putLookup(pk: string, sk: string, item: Record<string, unknown>): Promise<void> {
    await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { pk, sk },
        UpdateExpression: 'SET userId = :userId, updatedAt = :now',
        ExpressionAttributeValues: { ':userId': item.userId, ':now': Date.now() },
      })
    );
  }

  async getLookup(pk: string, sk: string): Promise<Record<string, unknown> | null> {
    const { Item } = await this.db.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk, sk },
        ConsistentRead: true,
      })
    );
    return Item ?? null;
  }

  async deleteLookup(pk: string, sk: string): Promise<void> {
    await this.db.send(
      new DeleteCommand({
        TableName: this.table,
        Key: { pk, sk },
      })
    );
  }

  async listJsonDocuments(userId: string, prefix: string) {
    const items: {
      sk: string;
      version: number;
      updatedAt: number;
      data: unknown;
    }[] = [];
    for await (const row of this.queryAll(userId, { prefix })) {
      if (!row.data) continue;
      items.push({
        sk: row.sk as string,
        version: Number(row.version ?? 1),
        updatedAt: Number(row.updatedAt ?? 0),
        data: unpack(row.data as Uint8Array),
      });
    }
    return items;
  }

  async putJsonDocument(
    userId: string,
    sk: string,
    data: unknown,
    expectedVersion: number | null,
  ): Promise<{ version: number; updatedAt: number }> {
    await this.ensureWritable(userId);
    const now = Date.now();
    const nextVersion = (expectedVersion ?? 0) + 1;
    const item = {
      TableName: this.table,
      Key: { pk: userKey(userId), sk },
      UpdateExpression: 'SET #data = :data, updatedAt = :now, version = :version',
      ExpressionAttributeNames: { '#data': 'data' },
      ExpressionAttributeValues: {
        ':data': pack(data),
        ':now': now,
        ':version': nextVersion,
        ...(expectedVersion != null && { ':expected': expectedVersion }),
      },
      ...(expectedVersion != null && {
        ConditionExpression: 'attribute_not_exists(version) OR version = :expected',
      }),
    };
    try {
      await this.db.send(new UpdateCommand(item));
    } catch (e) {
      if ((e as { name?: string }).name === 'ConditionalCheckFailedException') {
        throw new AccountError(409, 'document_conflict', 'Someone else changed this. Reload and try again');
      }
      throw e;
    }
    return { version: nextVersion, updatedAt: now };
  }

  async deleteDocument(userId: string, sk: string): Promise<void> {
    await this.ensureWritable(userId);
    await this.deleteKeys(userId, [sk]);
  }

  async saveStravaTokens(userId: string, tokens: unknown): Promise<void> {
    await this.ensureWritable(userId);
    const sealed = sealUserPayload(userId, tokens);
    await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { pk: userKey(userId), sk: STRAVA_KEY },
        UpdateExpression: 'SET sealed = :sealed, updatedAt = :now',
        ExpressionAttributeValues: { ':sealed': sealed, ':now': Date.now() },
      })
    );
  }

  async readStravaTokens<T>(userId: string): Promise<T | null> {
    const { Item } = await this.db.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk: userKey(userId), sk: STRAVA_KEY },
        ConsistentRead: true,
      })
    );
    if (!Item?.sealed || typeof Item.sealed !== 'string') return null;
    return openUserPayload<T>(userId, Item.sealed);
  }

  private async deleteSessionToken(sid: string): Promise<void> {
    await this.db.send(
      new DeleteCommand({
        TableName: this.table,
        Key: { pk: SESSION_GSI_PK(sid), sk: SESSION_GSI_SK },
      })
    );
  }

  async saveBrowserSession(
    sid: string,
    userId: string,
    email: string | null,
    tokens: unknown,
    expiresAt: number,
  ): Promise<void> {
    await this.ensureWritable(userId);
    const sealed = sealUserPayload(userId, tokens);
    await this.transact([
      {
        Put: {
          TableName: this.table,
          Item: {
            pk: SESSION_GSI_PK(sid),
            sk: SESSION_GSI_SK,
            userId,
            email,
            sealed,
            expiresAt,
          },
        },
      },
      {
        Put: {
          TableName: this.table,
          Item: { pk: userKey(userId), sk: sessionUserKey(sid), expiresAt },
        },
      },
    ]);
  }

  async loadBrowserSession(sid: string): Promise<{
    userId: string;
    email: string | null;
    tokens: unknown;
    expiresAt: number;
  } | null> {
    const { Item } = await this.db.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk: SESSION_GSI_PK(sid), sk: SESSION_GSI_SK },
        ConsistentRead: true,
      })
    );
    if (!Item?.sealed || typeof Item.sealed !== 'string') return null;
    const userId = Item.userId as string;
  const expiresAt = Number(Item.expiresAt ?? 0);
    if (!userId || expiresAt <= Date.now()) {
      await this.removeBrowserSession(sid).catch(() => {});
      return null;
    }
    return {
      userId,
      email: typeof Item.email === 'string' ? Item.email : null,
      tokens: openUserPayload(userId, Item.sealed),
      expiresAt,
    };
  }

  async removeBrowserSession(sid: string): Promise<void> {
    const { Item } = await this.db.send(
      new GetCommand({
        TableName: this.table,
        Key: { pk: SESSION_GSI_PK(sid), sk: SESSION_GSI_SK },
        ConsistentRead: true,
      })
    );
    const userId = Item?.userId as string | undefined;
    await this.deleteSessionToken(sid);
    if (userId) await this.deleteKeys(userId, [sessionUserKey(sid)]);
  }

  async clearStravaTokens(userId: string): Promise<void> {
    await this.ensureWritable(userId);
    await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { pk: userKey(userId), sk: STRAVA_KEY },
        UpdateExpression: 'REMOVE sealed SET updatedAt = :now',
        ExpressionAttributeValues: { ':now': Date.now() },
      })
    );
  }

  async getAiConsent(userId: string): Promise<boolean> {
    const doc = await this.getJsonDocument(userId, AI_PREFS_KEY);
    return Boolean((doc?.data as { enabled?: unknown } | undefined)?.enabled === true);
  }

  async putAiConsent(userId: string, enabled: boolean): Promise<void> {
    const current = await this.getJsonDocument(userId, AI_PREFS_KEY);
    await this.putJsonDocument(userId, AI_PREFS_KEY, { enabled }, current?.version ?? null);
  }

  async getAiUsage(
    userId: string,
    day: string,
    month: string
  ): Promise<{ dayCalls: number; monthMicros: number }> {
    const [dayItem, monthItem] = await Promise.all([
      this.db.send(
        new GetCommand({
          TableName: this.table,
          Key: { pk: userKey(userId), sk: aiDayKey(day) },
          ConsistentRead: true,
        })
      ),
      this.db.send(
        new GetCommand({
          TableName: this.table,
          Key: { pk: userKey(userId), sk: aiMonthKey(month) },
          ConsistentRead: true,
        })
      ),
    ]);
    return {
      dayCalls: Number(dayItem.Item?.calls ?? 0),
      monthMicros: Number(monthItem.Item?.micros ?? 0),
    };
  }

  async reserveAiCall(
    userId: string,
    opts: {
      day: string;
      month: string;
      reservedMicros: number;
      userMonthLimit: number;
      appMonthLimit: number;
      dailyCalls: number;
      lockMs: number;
      now: number;
      dayResetsOn: string;
      monthResetsOn: string;
    }
  ): Promise<void> {
    await this.ensureWritable(userId);
    const userMonthMax = opts.userMonthLimit - opts.reservedMicros;
    const appMonthMax = opts.appMonthLimit - opts.reservedMicros;
    const failed = await this.transact([
      {
        Update: {
          TableName: this.table,
          Key: { pk: userKey(userId), sk: USAGE },
          UpdateExpression: 'SET aiCheckedAt = :now',
          ConditionExpression: 'attribute_not_exists(deletingAt)',
          ExpressionAttributeValues: { ':now': opts.now },
        },
      },
      {
        Update: {
          TableName: this.table,
          Key: { pk: userKey(userId), sk: aiDayKey(opts.day) },
          UpdateExpression: 'ADD calls :one',
          ConditionExpression: 'attribute_not_exists(calls) OR calls < :limit',
          ExpressionAttributeValues: { ':one': 1, ':limit': opts.dailyCalls },
        },
      },
      {
        Update: {
          TableName: this.table,
          Key: { pk: userKey(userId), sk: aiMonthKey(opts.month) },
          UpdateExpression: 'ADD micros :reserve, calls :one',
          ConditionExpression: 'attribute_not_exists(micros) OR micros <= :max',
          ExpressionAttributeValues: {
            ':reserve': opts.reservedMicros,
            ':one': 1,
            ':max': userMonthMax,
          },
        },
      },
      {
        Update: {
          TableName: this.table,
          Key: { pk: APP_AI_PK, sk: appSpendKey(opts.month) },
          UpdateExpression: 'ADD micros :reserve',
          ConditionExpression: 'attribute_not_exists(micros) OR micros <= :max',
          ExpressionAttributeValues: { ':reserve': opts.reservedMicros, ':max': appMonthMax },
        },
      },
      {
        Put: {
          TableName: this.table,
          Item: {
            pk: userKey(userId),
            sk: AI_LOCK_KEY,
            expiresAt: opts.now + opts.lockMs,
            reservedMicros: opts.reservedMicros,
            month: opts.month,
          },
          ConditionExpression: 'attribute_not_exists(pk) OR expiresAt < :now',
          ExpressionAttributeValues: { ':now': opts.now },
        },
      },
    ]);
    if (!failed) return;
    if (failed[0]) {
      throw new AccountError(409, 'account_deleting', 'Your account is being deleted. Try again soon');
    }
    if (failed[4]) {
      throw new AccountError(429, 'ai_busy', 'An AI explanation is already running. Try again soon');
    }
    if (failed[1]) {
      throw new AccountError(
        429,
        'ai_limit',
        `You have used today's ${opts.dailyCalls} AI calls. They reset on ${opts.dayResetsOn}`
      );
    }
    if (failed[2]) {
      throw new AccountError(
        429,
        'ai_limit',
        `You have reached this month's $1 AI limit. It resets on ${opts.monthResetsOn}`
      );
    }
    throw new AccountError(
      429,
      'ai_limit',
      `AI is paused because this month's app limit was reached. It resets on ${opts.monthResetsOn}`
    );
  }

  async settleAiCall(
    userId: string,
    opts: { month: string; reservedMicros: number; actualMicros: number }
  ): Promise<void> {
    const delta = opts.actualMicros - opts.reservedMicros;
    await this.transact([
      {
        Update: {
          TableName: this.table,
          Key: { pk: userKey(userId), sk: aiMonthKey(opts.month) },
          UpdateExpression: 'ADD micros :delta',
          ExpressionAttributeValues: { ':delta': delta },
        },
      },
      {
        Update: {
          TableName: this.table,
          Key: { pk: APP_AI_PK, sk: appSpendKey(opts.month) },
          UpdateExpression: 'ADD micros :delta',
          ExpressionAttributeValues: { ':delta': delta },
        },
      },
      {
        Delete: {
          TableName: this.table,
          Key: { pk: userKey(userId), sk: AI_LOCK_KEY },
        },
      },
    ]);
  }

  async deleteAiData(userId: string): Promise<void> {
    await this.ensureWritable(userId);
    const keys: string[] = [];
    for await (const sk of this.queryKeys(userId, 'AI')) keys.push(sk);
    for await (const sk of this.queryKeys(userId, 'GOALS')) keys.push(sk);
    await this.deleteKeys(userId, keys);
  }

  /** Returns null on success, or which items' conditions failed. Retries write conflicts. */
  private async transact(items: TransactItem[]): Promise<boolean[] | null> {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      if (attempt > 0) await backoff(attempt);
      try {
        await this.db.send(new TransactWriteCommand({ TransactItems: items }));
        return null;
      } catch (e) {
        if (e instanceof TransactionConflictException) continue;
        if (!(e instanceof TransactionCanceledException)) throw e;
        const reasons = (e.CancellationReasons ?? []).map((r) => r.Code);
        if (reasons.includes('ConditionalCheckFailed')) {
          return reasons.map((code) => code === 'ConditionalCheckFailed');
        }
        if (!reasons.some((code) => RETRY_REASONS.has(code ?? ''))) throw e;
      }
    }
    throw busy();
  }
}

function createStore({ tableName, region, roleArn, endpoint }: DataConfig): AccountStore {
  const client = new DynamoDBClient({
    region,
    maxAttempts: 4,
    requestHandler: { connectionTimeout: 3000, requestTimeout: 10_000 },
    ...(endpoint && { endpoint }),
    ...(roleArn && {
      credentials: fromTemporaryCredentials({
        params: { RoleArn: roleArn, RoleSessionName: 'paddleerg-server' },
        clientConfig: { region },
      }),
    }),
  });
  return new AccountStore(withTableBudget(DynamoDBDocumentClient.from(client)), tableName);
}

let cached: { key: string; store: AccountStore } | null = null;

export function getAccountStore(): AccountStore {
  const config = getDataConfig();
  const key = JSON.stringify(config);
  if (cached?.key !== key) cached = { key, store: createStore(config) };
  return cached.store;
}

/** Tests that replace the table budget or env must drop the cached client. */
export function resetAccountStoreCache(): void {
  cached = null;
}
