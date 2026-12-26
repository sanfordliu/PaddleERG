import { randomUUID } from 'crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { configureCognito, createLocalTable, samples, START, workout } from './fixtures';
import { workoutUpload } from '../schema';
import { ACCOUNT_LIMITS } from '../config';
import { getTableBudget, replaceTableBudget, TableBudget } from '../tableBudget';
import { getAccountStore, resetAccountStoreCache } from '../store';

const endpoint = process.env.DATA_TEST_ENDPOINT;
const FIVE_HOUR_SAMPLES = 5 * 3_600;

(endpoint ? describe : describe.skip)('table throughput against DynamoDB Local', () => {
  const table = `throughput-${randomUUID()}`;
  let userId: string;

  beforeAll(async () => {
    process.env.AWS_ACCESS_KEY_ID = 'local';
    process.env.AWS_SECRET_ACCESS_KEY = 'local';
    process.env.DATA_TABLE_NAME = table;
    process.env.DATA_ENDPOINT = endpoint;
    process.env.DATA_TABLE_READ_UNITS_PER_SEC = '50';
    process.env.DATA_TABLE_WRITE_UNITS_PER_SEC = '50';
    process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    delete process.env.DATA_ROLE_ARN;
    configureCognito();
    await createLocalTable(endpoint!, table);
    replaceTableBudget(new TableBudget(50, 50));
    resetAccountStoreCache();
  });

  afterAll(() => {
    replaceTableBudget(null);
    resetAccountStoreCache();
  });

  beforeEach(() => {
    userId = randomUUID();
    getTableBudget().resetPeaks();
  });

  async function saveWorkout(store: ReturnType<typeof getAccountStore>, id: string, count: number) {
    const upload = workoutUpload.parse(workout(count, START));
    const started = await store.startUpload(userId, id, upload);
    if (started.status !== 'pending') return;
    const { uploadId, missingChunks } = started;
    for (const index of missingChunks) {
      const length = Math.min(600, count - index * 600);
      await store.putSamples(userId, id, uploadId, index, samples(length, index * 600));
    }
    await store.completeUpload(userId, id, uploadId);
  }

  test('a five-hour import and parallel uploads stay within 50 write units per second', async () => {
    expect(FIVE_HOUR_SAMPLES).toBeLessThanOrEqual(ACCOUNT_LIMITS.samplesPerWorkout);
    const store = getAccountStore();
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    await Promise.all([
      saveWorkout(store, ids[0], FIVE_HOUR_SAMPLES),
      saveWorkout(store, ids[1], 1_200),
      saveWorkout(store, ids[2], 1_200),
    ]);
    const peaks = getTableBudget().peaks();
    expect(peaks.writes).toBeLessThanOrEqual(50);
    expect(peaks.reads).toBeLessThanOrEqual(50);
  }, 120_000);

  test('a full account delete with many hours of workouts stays within 50 write units per second', async () => {
    const store = getAccountStore();
    for (let i = 0; i < 8; i++) {
      await saveWorkout(store, randomUUID(), 7_200);
    }
    getTableBudget().resetPeaks();
    let done = false;
    while (!done) {
      done = await store.deleteEverything(userId, 60_000);
    }
    const peaks = getTableBudget().peaks();
    expect(peaks.writes).toBeLessThanOrEqual(50);

    const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1', endpoint }));
    const left = await db.send(
      new QueryCommand({
        TableName: table,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': `USER#${userId}` },
      })
    );
    expect(left.Items ?? []).toHaveLength(0);
  }, 180_000);
});