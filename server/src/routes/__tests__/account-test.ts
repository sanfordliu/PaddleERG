import { randomUUID } from 'crypto';
import { connect, type AddressInfo } from 'net';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { Express } from 'express';
import request from 'supertest';
import {
  configureCognito,
  createLocalTable,
  samples,
  START,
  token,
  trustTestKeys,
  workout,
} from '../../account/__tests__/fixtures';
import { ACCOUNT_LIMITS } from '../../account/config';
import { workoutUpload } from '../../account/schema';
import { AccountStore, getAccountStore } from '../../account/store';
import { createApp } from '../../app';

const prev = { ...process.env };

function client(app: Express, user: string) {
  const auth = `Bearer ${token(user)}`;
  const send = (method: 'get' | 'put' | 'post' | 'patch' | 'delete', path: string, body?: object) => {
    const req = request(app)[method](`/api${path}`).set('Authorization', auth);
    return body ? req.send(body) : req;
  };
  return {
    send,
    async save(id: string, count: number, startedAt = START) {
      const start = await send('put', `/workouts/${id}`, workout(count, startedAt));
      const { uploadId, missingChunks } = start.body;
      for (const index of missingChunks) {
        const length = Math.min(600, count - index * 600);
        await send('put', `/workouts/${id}/samples/${index}`, {
          uploadId,
          samples: samples(length, index * 600),
        }).expect(200);
      }
      await send('post', `/workouts/${id}/complete`, { uploadId }).expect(200);
      return uploadId as string;
    },
  };
}

afterAll(() => {
  process.env = prev;
});

describe('without storage or sign-in set up', () => {
  beforeEach(() => {
    process.env = { ...prev };
    delete process.env.DATA_TABLE_NAME;
  });

  test('the app is told storage is off and every other route refuses', async () => {
    const app = createApp();
    const config = await request(app).get('/api/config').expect(200);
    expect(config.body).toEqual({ storage: false, ai: false });
    const res = await request(app).get('/api/workouts').expect(503);
    expect(res.body.code).toBe('storage_unconfigured');
    await request(app).get('/health').expect(200);
  });

  test('a table without Cognito is still off', async () => {
    process.env.DATA_TABLE_NAME = 'table';
    delete process.env.COGNITO_USER_POOL_ID;
    const config = await request(createApp()).get('/api/config');
    expect(config.body).toEqual({ storage: false, ai: false });
  });
});

describe('before the store is reached', () => {
  beforeEach(() => {
    process.env = { ...prev, DATA_TABLE_NAME: 'unused' };
    configureCognito();
    trustTestKeys();
  });
  afterEach(() => jest.restoreAllMocks());

  test('every route needs a valid token', async () => {
    const app = createApp();
    const routes: ['get' | 'put' | 'post' | 'patch' | 'delete', string][] = [
      ['get', '/account'],
      ['get', '/account/export'],
      ['delete', '/account/data'],
      ['get', '/workouts'],
      ['put', '/workouts/workout-1'],
      ['put', '/workouts/workout-1/samples/0'],
      ['post', '/workouts/workout-1/complete'],
      ['get', '/workouts/workout-1'],
      ['get', '/workouts/workout-1/samples/0'],
      ['patch', '/workouts/workout-1'],
      ['delete', '/workouts/workout-1'],
    ];
    for (const [method, path] of routes) {
      await request(app)[method](`/api${path}`).expect(401);
      const forged = token('user-a', {}, { forged: true });
      await request(app)[method](`/api${path}`).set('Authorization', `Bearer ${forged}`).expect(401);
    }
  });

  test('replies are never cached', async () => {
    const res = await request(createApp()).get('/api/workouts');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  test('rejects bad IDs, bad JSON, oversized bodies and unknown paths', async () => {
    const { send } = client(createApp(), 'user-a');
    await send('get', '/workouts/short').expect(400);
    await send('get', `/workouts/${encodeURIComponent('a#b#c#d#e#f')}`).expect(400);
    await send('get', '/workouts/workout-1/samples/-1').expect(400);
    await send('get', '/workouts?cursor=USER%23user-b').expect(400);
    await send('delete', '/account/data', {}).expect(400);
    await send('get', '/nothing').expect(404);
    await send('put', '/workouts/workout-1', { notes: 'x'.repeat(600_000) }).expect(413);
    await request(createApp())
      .put('/api/workouts/workout-1')
      .set('Authorization', `Bearer ${token('user-a')}`)
      .set('Content-Type', 'application/json')
      .send('{"notes": "private')
      .expect(400);
  });

  test('limits are per user, with a tighter one for whole-account requests', async () => {
    jest.spyOn(AccountStore.prototype, 'usage').mockResolvedValue({ workouts: 0, samples: 0, deleting: false });
    jest.spyOn(AccountStore.prototype, 'deleteEverything').mockResolvedValue(true);
    const app = createApp({ address: 6, user: 3, costly: 9, samples: 9, wholeAccount: 1 });
    const a = client(app, 'user-a');
    const confirm = { confirm: 'delete-all-my-data' };
    await a.send('delete', '/account/data', confirm).expect(200);
    await a.send('delete', '/account/data', confirm).expect(429);
    await a.send('get', '/account').expect(200);
    await a.send('get', '/account').expect(429);
    await client(app, 'user-b').send('get', '/account').expect(200);
    await client(app, 'user-b').send('get', '/account').expect(200);
    await client(app, 'user-c').send('get', '/account').expect(429);
  });

  test('lists and new uploads have their own lower limit', async () => {
    jest.spyOn(AccountStore.prototype, 'listWorkouts').mockResolvedValue({ workouts: [], cursor: null });
    const app = createApp({ address: 99, user: 99, costly: 2, samples: 1, wholeAccount: 9 });
    const a = client(app, 'user-a');
    await a.send('get', '/workouts').expect(200);
    await a.send('put', '/workouts/workout-1', {}).expect(400);
    await a.send('get', '/workouts').expect(429);
    await a.send('put', '/workouts/workout-1/samples/0', {}).expect(400);
    await a.send('put', '/workouts/workout-1/samples/0', {}).expect(429);
  });

  test('a user can run only one export at a time', async () => {
    let finish = () => {};
    const waiting = new Promise<void>((resolve) => (finish = resolve));
    const started = new Promise<void>((resolve) => {
      jest.spyOn(AccountStore.prototype, 'exportAll').mockImplementation(async function* () {
        resolve();
        await waiting;
        yield { type: 'other' };
      });
    });
    const { send } = client(createApp(), 'user-a');
    const first = send('get', '/account/export').then((res) => res);
    await started;
    await send('get', '/account/export').expect(429);
    finish();
    expect((await first).body.records).toEqual([{ type: 'other' }]);
    await send('get', '/account/export').expect(200);
  });

  test('an export that is no longer being read is dropped', async () => {
    const limits = ACCOUNT_LIMITS as { exportStallMs: number };
    const normal = limits.exportStallMs;
    limits.exportStallMs = 100;
    let sent = 0;
    let closed = false;
    jest.spyOn(AccountStore.prototype, 'exportAll').mockImplementation(async function* () {
      try {
        for (; sent < 1000; sent++) yield { type: 'other', text: 'x'.repeat(1_000_000) };
      } finally {
        closed = true;
      }
    });
    const server = createApp().listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const socket = connect(port, '127.0.0.1').on('error', () => {});
      socket.pause();
      socket.write(
        `GET /api/account/export HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token('user-a')}\r\n\r\n`
      );
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(closed).toBe(true);
      expect(sent).toBeLessThan(100);
      socket.destroy();
    } finally {
      limits.exportStallMs = normal;
      server.close();
    }
  });

  test('an export that takes too long is dropped, however slowly it is read', async () => {
    const limits = ACCOUNT_LIMITS as { exportMs: number };
    const normal = limits.exportMs;
    limits.exportMs = 200;
    jest.spyOn(AccountStore.prototype, 'exportAll').mockImplementation(async function* () {
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        yield { type: 'other' };
      }
    });
    try {
      await expect(client(createApp(), 'user-a').send('get', '/account/export')).rejects.toThrow();
    } finally {
      limits.exportMs = normal;
    }
  });

  test('failures are logged without personal data', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const failure = Object.assign(new Error('item for USER#user-a: private note'), {
      name: 'AccessDeniedException',
      $metadata: { httpStatusCode: 400, requestId: 'aws-request' },
    });
    jest.spyOn(AccountStore.prototype, 'getWorkout').mockRejectedValue(failure);
    const res = await client(createApp(), 'user-a').send('get', '/workouts/workout-1').expect(503);
    expect(JSON.stringify(res.body)).not.toContain('private');
    expect(log.mock.calls).toEqual([
      [
        JSON.stringify({
          event: 'account_api_error',
          method: 'GET',
          route: '/workouts/:id',
          error: 'AccessDeniedException',
          awsStatus: 400,
          awsRequestId: 'aws-request',
        }),
      ],
    ]);
  });
});

// CI runs DynamoDB Local. Without it these are skipped, so `npm test` needs no database.
const endpoint = process.env.DATA_TEST_ENDPOINT;
(endpoint ? describe : describe.skip)('with DynamoDB Local', () => {
  const table = `test-${randomUUID()}`;
  let app: Express;
  let db: DynamoDBDocumentClient;
  let log: jest.SpyInstance;
  let a: ReturnType<typeof client>;
  let b: ReturnType<typeof client>;
  let userA: string;
  let id: string;

  const itemsOf = async (user: string) =>
    (
      await db.send(
        new QueryCommand({
          TableName: table,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': `USER#${user}` },
        })
      )
    ).Items ?? [];

  beforeAll(async () => {
    process.env = {
      ...prev,
      AWS_ACCESS_KEY_ID: 'local',
      AWS_SECRET_ACCESS_KEY: 'local',
      DATA_TABLE_NAME: table,
      DATA_ENDPOINT: endpoint,
      TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
      DATA_TABLE_READ_UNITS_PER_SEC: '50',
      DATA_TABLE_WRITE_UNITS_PER_SEC: '50',
    };
    delete process.env.DATA_ROLE_ARN;
    configureCognito();
    trustTestKeys();
    await createLocalTable(endpoint!, table);
    db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1', endpoint }));
    app = createApp({
      address: 10_000,
      user: 10_000,
      costly: 10_000,
      samples: 10_000,
      wholeAccount: 100,
    });
  });

  beforeEach(() => {
    log = jest.spyOn(console, 'error').mockImplementation(() => {});
    userA = randomUUID();
    a = client(app, userA);
    b = client(app, randomUUID());
    id = randomUUID();
  });

  afterEach(() => {
    expect(log).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  test('a saved workout comes back complete', async () => {
    await a.save(id, 1300);
    const sent = workout(1300);
    const { body } = await a.send('get', `/workouts/${id}`).expect(200);
    expect(body).toMatchObject({
      ...sent,
      id,
      sampleChunks: 3,
      summary: { ...sent.summary, averagePaceSecondsPer500m: 151.235 },
    });
    const last = await a.send('get', `/workouts/${id}/samples/2`).expect(200);
    expect(last.body.samples).toEqual(samples(100, 1200));
    await a.send('get', `/workouts/${id}/samples/3`).expect(404);
    const account = await a.send('get', '/account').expect(200);
    expect(account.body.usage).toEqual({ workouts: 1, samples: 1300, deleting: false });
  });

  test('saves the longest workout allowed', async () => {
    await a.save(id, 86_400);
    const last = await a.send('get', `/workouts/${id}/samples/143`).expect(200);
    expect(last.body.samples.t).toHaveLength(600);
  }, 60_000);

  test('one user cannot read, change, list, export or delete another user’s workout', async () => {
    const uploadId = await a.save(id, 700);
    const before = await itemsOf(userA);

    await b.send('get', `/workouts/${id}`).expect(404);
    await b.send('get', `/workouts/${id}/samples/0`).expect(404);
    await b.send('patch', `/workouts/${id}`, { notes: 'changed' }).expect(404);
    await b.send('put', `/workouts/${id}/samples/0`, { uploadId, samples: samples(600) }).expect(404);
    await b.send('post', `/workouts/${id}/complete`, { uploadId }).expect(404);
    await b.send('delete', `/workouts/${id}`).expect(204);
    expect((await b.send('get', '/workouts')).body).toEqual({ workouts: [], cursor: null });
    const stolenCursor = `/workouts?cursor=${START}.${id}`;
    expect((await b.send('get', stolenCursor)).body.workouts).toEqual([]);
    expect((await b.send('get', '/account/export')).body.records).toEqual([]);
    await b.send('delete', '/account/data', { confirm: 'delete-all-my-data' }).expect(200);

    // Naming the other user in the request changes nothing.
    await b.send('get', `/workouts/${id}?userId=${userA}`).expect(404);
    await b.send('put', `/workouts/${id}`, { ...workout(700), userId: userA }).expect(400);

    expect(await itemsOf(userA)).toEqual(before);
  });

  test('two users can use the same workout ID', async () => {
    await a.save(id, 10);
    await b.save(id, 20);
    expect((await a.send('get', `/workouts/${id}`)).body.sampleCount).toBe(10);
    expect((await b.send('get', `/workouts/${id}`)).body.sampleCount).toBe(20);
  });

  test('a partial upload is never shown and can be resumed', async () => {
    const start = await a.send('put', `/workouts/${id}`, workout(1300)).expect(200);
    expect(start.body).toMatchObject({ status: 'pending', samplesPerChunk: 600, missingChunks: [0, 1, 2] });
    const { uploadId } = start.body;
    await a.send('put', `/workouts/${id}/samples/1`, { uploadId, samples: samples(600, 600) }).expect(200);

    const early = await a.send('post', `/workouts/${id}/complete`, { uploadId }).expect(409);
    expect(early.body).toMatchObject({ code: 'missing_samples', missingChunks: [0, 2] });
    await a.send('get', `/workouts/${id}`).expect(404);
    await a.send('get', `/workouts/${id}/samples/1`).expect(404);
    await a.send('patch', `/workouts/${id}`, { notes: 'x' }).expect(404);
    expect((await a.send('get', '/workouts')).body.workouts).toEqual([]);

    const wrongLength = { uploadId, samples: samples(99, 1200) };
    await a.send('put', `/workouts/${id}/samples/2`, wrongLength).expect(400);
    await a.send('put', `/workouts/${id}/samples/3`, wrongLength).expect(400);

    const again = await a.send('put', `/workouts/${id}`, workout(1300)).expect(200);
    expect(again.body).toMatchObject({ uploadId, missingChunks: [0, 2] });
    await a.save(id, 1300);
    expect((await a.send('get', '/workouts')).body.workouts).toHaveLength(1);
  });

  test('checking an unfinished upload never reads its samples', async () => {
    const { uploadId } = (await a.send('put', `/workouts/${id}`, workout(1300))).body;
    for (const index of [0, 1]) {
      const chunk = { uploadId, samples: samples(600, index * 600) };
      await a.send('put', `/workouts/${id}/samples/${index}`, chunk).expect(200);
    }
    const query = jest.spyOn(getAccountStore() as never, 'queryAll');
    await a.send('post', `/workouts/${id}/complete`, { uploadId }).expect(409);
    await getAccountStore().startUpload(userA, id, workoutUpload.parse(workout(1300)));
    expect(query).not.toHaveBeenCalled();
  });

  test('saving again never makes a duplicate, and a different workout cannot replace it', async () => {
    const uploadId = await a.save(id, 700);
    expect((await a.send('put', `/workouts/${id}`, workout(700))).body).toEqual({ status: 'complete' });
    await a.send('post', `/workouts/${id}/complete`, { uploadId }).expect(200);
    const changed = { uploadId, samples: samples(600, 5000) };
    await a.send('put', `/workouts/${id}/samples/0`, changed).expect(200);
    const stored = await a.send('get', `/workouts/${id}/samples/0`);
    expect(stored.body.samples).toEqual(samples(600));
    const conflict = await a.send('put', `/workouts/${id}`, workout(701)).expect(409);
    expect(conflict.body.code).toBe('workout_conflict');
    expect((await a.send('get', '/account')).body.usage.workouts).toBe(1);
  });

  test('many saves of one workout at once leave exactly one', async () => {
    const starts = await Promise.all(
      Array.from({ length: 8 }, () => a.send('put', `/workouts/${id}`, workout(5)))
    );
    expect(new Set(starts.map((r) => r.body.uploadId)).size).toBe(1);
    const { uploadId } = starts[0].body;
    const chunk = { uploadId, samples: samples(5) };
    await Promise.all(
      Array.from({ length: 4 }, () => a.send('put', `/workouts/${id}/samples/0`, chunk).expect(200))
    );
    await Promise.all(
      Array.from({ length: 4 }, () => a.send('post', `/workouts/${id}/complete`, { uploadId }).expect(200))
    );
    expect((await a.send('get', '/account')).body.usage).toMatchObject({ workouts: 1, samples: 5 });
  });

  test('a corrected upload replaces an unfinished one and leaves nothing behind', async () => {
    const old = (await a.send('put', `/workouts/${id}`, workout(1300))).body.uploadId;
    await a.send('put', `/workouts/${id}/samples/0`, { uploadId: old, samples: samples(600) });
    await a.send('put', `/workouts/${id}`, workout(700)).expect(200);
    // Summary, detail and usage: the old chunk is gone before the new upload is finished.
    expect(await itemsOf(userA)).toHaveLength(3);
    await a.save(id, 700);
    const late = { uploadId: old, samples: samples(600) };
    expect((await a.send('put', `/workouts/${id}/samples/0`, late).expect(409)).body.code).toBe('stale_upload');
    await a.send('post', `/workouts/${id}/complete`, { uploadId: old }).expect(409);
    expect((await a.send('get', '/account')).body.usage).toMatchObject({ workouts: 1, samples: 700 });
    // Summary, detail, two chunks, their record and usage.
    expect(await itemsOf(userA)).toHaveLength(6);
  });

  test('history is newest first and pages through everything once', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const [i, each] of ids.entries()) await a.save(each, 1, START + (i % 4) * 1000);
    const seen: { id: string; summary: { startedAt: number } }[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const query: string = cursor && `&cursor=${cursor}`;
      const { body } = await a.send('get', `/workouts?limit=2${query}`).expect(200);
      seen.push(...body.workouts);
      cursor = body.cursor;
    }
    expect(seen.map((w) => w.id).sort()).toEqual([...ids].sort());
    const times = seen.map((w) => w.summary.startedAt);
    expect(times).toEqual([...times].sort((x, y) => y - x));
  });

  test('a planned workout is stored in full and can be replaced or deleted', async () => {
    const plan = workout(1).detail.structured!.workout;
    await a.send('put', `/library/${plan.id}`, { workout: plan }).expect(200);
    expect((await a.send('get', '/library')).body.workouts).toEqual([
      expect.objectContaining({ id: plan.id, workout: plan }),
    ]);
    const renamed = { ...plan, name: 'Edited plan' };
    await a.send('put', `/library/${plan.id}`, { workout: renamed, version: 1 }).expect(200);
    expect((await a.send('get', '/library')).body.workouts[0].workout).toEqual(renamed);
    await a.send('delete', `/library/${plan.id}`).expect(204);
    expect((await a.send('get', '/library')).body.workouts).toEqual([]);
  });

  test('effort, notes, sport and results can be edited', async () => {
    await a.save(id, 1);
    const changes = {
      effortRating: null,
      notes: 'new',
      sportType: 'Canoeing',
      excludedFromBands: true,
      calculated: { version: 2, load: 41.5 },
    };
    const { body } = await a.send('patch', `/workouts/${id}`, changes).expect(200);
    const { sportType, ...fields } = changes;
    expect(body).toMatchObject({ ...fields, summary: { sportType, startedAt: START } });
  });

  test('deleting removes every part, can be repeated, and frees the ID', async () => {
    await a.save(id, 1300);
    await Promise.all([1, 2, 3].map(() => a.send('delete', `/workouts/${id}`).expect(204)));
    await a.send('delete', `/workouts/${id}`).expect(204);
    await a.send('get', `/workouts/${id}`).expect(404);
    expect(await itemsOf(userA)).toEqual([
      { pk: `USER#${userA}`, sk: 'USAGE', workouts: 0, samples: 0 },
    ]);
    await a.save(id, 700);
    await a.send('get', `/workouts/${id}`).expect(200);
  });

  test('a slow delete cannot remove a newer upload with the same ID', async () => {
    await a.save(id, 700);
    const store = getAccountStore();
    const uploadParts = AccountStore.prototype['uploadParts'];
    jest.spyOn(store as never, 'uploadParts').mockImplementationOnce((async () => {
      const parts = await uploadParts.call(store, userA, id);
      await store.deleteWorkout(userA, id);
      await a.save(id, 700);
      return parts;
    }) as never);
    await store.deleteWorkout(userA, id);
    await a.send('get', `/workouts/${id}`).expect(200);
    await a.send('get', `/workouts/${id}/samples/1`).expect(200);
    expect(await store.usage(userA)).toMatchObject({ workouts: 1, samples: 700 });
  });

  test('a delete interrupted before its last step can still find every sample', async () => {
    await a.save(id, 1300);
    const store = getAccountStore();
    const deleteKeys = AccountStore.prototype['deleteKeys'];
    const spy = jest.spyOn(store as never, 'deleteKeys') as jest.SpyInstance;
    spy.mockImplementationOnce(async (user: string, keys: string[]) => {
      await deleteKeys.call(store, user, keys.slice(0, 2));
      throw new Error('stopped');
    });
    await expect(store.deleteWorkout(userA, id)).rejects.toThrow('stopped');
    await a.send('get', `/workouts/${id}`).expect(404);
    await store.deleteWorkout(userA, id);
    expect((await itemsOf(userA)).map((item) => item.sk)).toEqual(['USAGE']);
  });

  test('old unfinished uploads and interrupted deletes are cleaned up; recent ones stay', async () => {
    const recent = randomUUID();
    const interrupted = randomUUID();
    const finished = randomUUID();
    const { uploadId } = (await a.send('put', `/workouts/${id}`, workout(600))).body;
    await a.send('put', `/workouts/${id}/samples/0`, { uploadId, samples: samples(600) }).expect(200);
    await a.save(finished, 1);
    const store = getAccountStore();
    await store.cleanUpOpenUploads(userA);
    expect((await store.usage(userA)).workouts).toBe(2);
    const later = Date.now() + 31 * 86_400_000;
    await store.cleanUpOpenUploads(userA, later);
    expect(await store.usage(userA)).toMatchObject({ workouts: 1, samples: 1 });

    await a.save(interrupted, 1);
    await db.send(
      new UpdateCommand({
        TableName: table,
        Key: { pk: `USER#${userA}`, sk: `WORKOUT#${interrupted}` },
        UpdateExpression: 'SET #s = :s, listKey = :k',
        ExpressionAttributeNames: { '#s': 'state' },
        ExpressionAttributeValues: { ':s': 'deleting', ':k': `OPEN#0000000000000#${interrupted}` },
      })
    );
    await a.send('get', `/workouts/${interrupted}`).expect(404);
    await a.send('put', `/workouts/${recent}`, workout(5)).expect(200);
    await store.cleanUpOpenUploads(userA);
    const left = (await itemsOf(userA)).map((item) => item.sk as string);
    expect(left.some((sk) => sk.includes(interrupted) || sk.includes(id))).toBe(false);
    expect(left).toEqual(expect.arrayContaining([`WORKOUT#${finished}`, `WORKOUT#${recent}`]));
  });

  test('stops at the account limit', async () => {
    await a.save(id, 1);
    await db.send(
      new UpdateCommand({
        TableName: table,
        Key: { pk: `USER#${userA}`, sk: 'USAGE' },
        UpdateExpression: 'SET workouts = :w',
        ExpressionAttributeValues: { ':w': 10_000 },
      })
    );
    const res = await a.send('put', `/workouts/${randomUUID()}`, workout(1)).expect(409);
    expect(res.body.code).toBe('quota_exceeded');
  });

  test('export holds everything, including unfinished uploads', async () => {
    await a.save(id, 700);
    const open = randomUUID();
    await a.send('put', `/workouts/${open}`, workout(5)).expect(200);
    const res = await a.send('get', '/account/export').expect(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    const { records } = res.body;
    const saved = records.find((r: { id?: string }) => r.id === id);
    expect(saved).toMatchObject({ complete: true, notes: 'private note', sampleCount: 700 });
    const { uploadId } = saved;
    expect(records).toContainEqual({
      type: 'detail',
      workoutId: id,
      uploadId,
      detail: workout(700).detail,
    });
    expect(records.filter((r: { type: string }) => r.type === 'samples')).toEqual([
      { type: 'samples', workoutId: id, uploadId, index: 0, samples: samples(600) },
      { type: 'samples', workoutId: id, uploadId, index: 1, samples: samples(100, 600) },
    ]);
    expect(records.find((r: { id?: string }) => r.id === open)).toMatchObject({ complete: false });
    expect(records).toContainEqual({ type: 'other', key: 'USAGE', workouts: 2, samples: 705 });
  });

  test('full delete leaves nothing, for that user only', async () => {
    for (let i = 0; i < 30; i++) await a.save(randomUUID(), 1);
    await b.save(id, 1);
    for (let done = false; !done; ) {
      const res = await a.send('delete', '/account/data', { confirm: 'delete-all-my-data' }).expect(200);
      done = res.body.done === true;
    }
    expect(await itemsOf(userA)).toEqual([]);
    expect((await b.send('get', '/workouts')).body.workouts).toHaveLength(1);
    await a.save(id, 1);
  }, 180_000);

  test('an interrupted full delete refuses new saves until it is finished', async () => {
    for (let i = 0; i < 30; i++) await a.save(randomUUID(), 1);
    expect(await getAccountStore().deleteEverything(userA, -1)).toBe(false);
    const res = await a.send('put', `/workouts/${id}`, workout(1)).expect(409);
    expect(res.body.code).toBe('account_deleting');
    expect((await a.send('get', '/account')).body.usage.deleting).toBe(true);
    for (let done = false; !done; ) done = (await getAccountStore().deleteEverything(userA, 60_000)) === true;
    expect(await itemsOf(userA)).toEqual([]);
  }, 180_000);

  test('a slow full delete cannot remove a workout saved after another one finished', async () => {
    for (let i = 0; i < 30; i++) await a.save(randomUUID(), 1);
    const store = getAccountStore();
    const deleteKeys = jest.spyOn(store as never, 'deleteKeys') as jest.SpyInstance;
    const original = deleteKeys.getMockImplementation() ?? AccountStore.prototype['deleteKeys'];
    deleteKeys.mockImplementationOnce(async function (this: AccountStore, user: string, keys: string[]) {
      deleteKeys.mockRestore();
      for (let done = false; !done; ) done = (await store.deleteEverything(userA, 60_000)) === true;
      await a.save(id, 1);
      return original.call(store, user, keys);
    });
    for (let done = false; !done; ) done = (await store.deleteEverything(userA, 60_000)) === true;
    await a.send('get', `/workouts/${id}`).expect(200);
    await a.send('get', `/workouts/${id}/samples/0`).expect(200);
  }, 180_000);
});
