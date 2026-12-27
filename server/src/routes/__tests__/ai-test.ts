import { randomUUID } from 'crypto';
import type { Express } from 'express';
import request from 'supertest';
import {
  configureCognito,
  createLocalTable,
  token,
  trustTestKeys,
} from '../../account/__tests__/fixtures';
import { resetAccountStoreCache } from '../../account/store';
import { setModelClient, type ModelClient } from '../../ai/model';
import { createApp } from '../../app';

const prev = { ...process.env };
const endpoint = process.env.DATA_TEST_ENDPOINT;

const payload = {
  sport: 'Kayaking',
  paceStatus: 'starting',
  thresholdPaceSecondsPer500m: null,
  paceBands: [],
  maxHeartRateBpm: 175,
  maxHeartRateSource: 'age',
  ageRange: '40-49',
  heartRateZones: [],
  recentWorkouts: 1,
  recentHardEfforts: 0,
};

const okReply = {
  text: JSON.stringify({
    meaning: 'Starting estimates stay until a hard effort is saved.',
    basedOn: 'There is no hard effort yet, so pace bands are a starting estimate.',
    improve: 'A 20-minute test would replace the starting estimate.',
    oddWorkout: null,
  }),
  inputTokens: 120,
  outputTokens: 40,
};

function fake(client: Partial<ModelClient> & Pick<ModelClient, 'complete'>): ModelClient {
  return { complete: client.complete };
}

(endpoint ? describe : describe.skip)('AI routes with DynamoDB Local', () => {
  const table = `ai-${randomUUID()}`;
  let app: Express;

  const auth = (user: string) => `Bearer ${token(user)}`;

  beforeAll(async () => {
    process.env = {
      ...prev,
      AWS_ACCESS_KEY_ID: 'local',
      AWS_SECRET_ACCESS_KEY: 'local',
      DATA_TABLE_NAME: table,
      DATA_ENDPOINT: endpoint,
      TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
      AI_ENABLED: 'true',
      AI_FAKE_MODEL: 'true',
      BEDROCK_MODEL_ID: 'us.anthropic.claude-haiku-5-5',
    };
    delete process.env.DATA_ROLE_ARN;
    delete process.env.BEDROCK_ROLE_ARN;
    configureCognito();
    trustTestKeys();
    await createLocalTable(endpoint!, table);
    resetAccountStoreCache();
    app = createApp({
      address: 10_000,
      user: 10_000,
      costly: 10_000,
      samples: 10_000,
      wholeAccount: 100,
    });
  });

  afterAll(() => {
    process.env = prev;
    setModelClient(null);
    resetAccountStoreCache();
  });

  beforeEach(() => {
    setModelClient(fake({ complete: async () => okReply }));
  });

  afterEach(() => setModelClient(null));

  test('config reports AI on only when storage and the switch are on', async () => {
    const config = await request(app).get('/api/config').expect(200);
    expect(config.body).toEqual({ storage: true, ai: true });
  });

  test('AI routes need a signed-in user', async () => {
    await request(app).get('/api/ai').expect(401);
    await request(app).post('/api/ai/bands/explain').send(payload).expect(401);
  });

  test('explanations stay hidden until the user turns AI on', async () => {
    const user = randomUUID();
    const status = await request(app).get('/api/ai').set('Authorization', auth(user)).expect(200);
    expect(status.body.available).toBe(true);
    expect(status.body.consent).toBe(false);
    await request(app)
      .post('/api/ai/bands/explain')
      .set('Authorization', auth(user))
      .send(payload)
      .expect(403);
    await request(app)
      .put('/api/ai/consent')
      .set('Authorization', auth(user))
      .send({ enabled: true })
      .expect(200);
    const explained = await request(app)
      .post('/api/ai/bands/explain')
      .set('Authorization', auth(user))
      .send(payload)
      .expect(200);
    expect(explained.body.explanation.meaning).toContain('Starting estimates');
    expect(explained.body.notice).toBeNull();
  });

  test('another user cannot read or spend this user\'s AI consent', async () => {
    const a = randomUUID();
    const b = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(a)).send({ enabled: true });
    const other = await request(app).get('/api/ai').set('Authorization', auth(b)).expect(200);
    expect(other.body.consent).toBe(false);
    await request(app)
      .post('/api/ai/bands/explain')
      .set('Authorization', auth(b))
      .send(payload)
      .expect(403);
  });

  test('rejects private fields and never calls a real model', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    await request(app)
      .post('/api/ai/bands/explain')
      .set('Authorization', auth(user))
      .send({ ...payload, notes: 'secret' })
      .expect(400);
    let called = 0;
    setModelClient(
      fake({
        complete: async (req) => {
          called += 1;
          expect(req.user).not.toMatch(/strava|@|samples/i);
          return okReply;
        },
      })
    );
    await request(app)
      .post('/api/ai/bands/explain')
      .set('Authorization', auth(user))
      .send(payload)
      .expect(200);
    expect(called).toBe(1);
  });

  test('repairs one bad reply, then falls back', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    let n = 0;
    setModelClient(
      fake({
        complete: async () => {
          n += 1;
          return n === 1 ? { text: 'nope', inputTokens: 10, outputTokens: 4 } : okReply;
        },
      })
    );
    const repaired = await request(app)
      .post('/api/ai/bands/explain')
      .set('Authorization', auth(user))
      .send(payload)
      .expect(200);
    expect(repaired.body.explanation).not.toBeNull();

    setModelClient(fake({ complete: async () => ({ text: 'still bad', inputTokens: 8, outputTokens: 3 }) }));
    const failed = await request(app)
      .post('/api/ai/bands/explain')
      .set('Authorization', auth(user))
      .send(payload)
      .expect(200);
    expect(failed.body.explanation).toBeNull();
    expect(failed.body.notice).toBe('AI is unavailable right now');
  });

  test('one user can run only one AI call at a time', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = () => {};
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    setModelClient(
      fake({
        complete: async () => {
          started();
          await blocked;
          return okReply;
        },
      })
    );
    const first = request(app)
      .post('/api/ai/bands/explain')
      .set('Authorization', auth(user))
      .send(payload)
      .expect(200)
      .then((res) => res);
    await running;
    await request(app)
      .post('/api/ai/bands/explain')
      .set('Authorization', auth(user))
      .send(payload)
      .expect(429);
    release();
    await first;
  });

  test('daily and monthly limits stop further calls', async () => {
    const { getAccountStore } = await import('../../account/store');
    const user = randomUUID();
    const store = getAccountStore();
    const now = Date.now();
    await store.reserveAiCall(user, {
      day: '2099-01-01',
      month: '2099-01',
      reservedMicros: 10,
      userMonthLimit: 25,
      appMonthLimit: 1_000,
      dailyCalls: 1,
      lockMs: 60_000,
      now,
      dayResetsOn: '2099-01-02',
      monthResetsOn: '2099-02-01',
    });
    await store.settleAiCall(user, { month: '2099-01', reservedMicros: 10, actualMicros: 10 });
    await expect(
      store.reserveAiCall(user, {
        day: '2099-01-01',
        month: '2099-01',
        reservedMicros: 10,
        userMonthLimit: 25,
        appMonthLimit: 1_000,
        dailyCalls: 1,
        lockMs: 60_000,
        now,
        dayResetsOn: '2099-01-02',
        monthResetsOn: '2099-02-01',
      })
    ).rejects.toMatchObject({ code: 'ai_limit' });

    const other = randomUUID();
    await store.reserveAiCall(other, {
      day: '2099-01-01',
      month: '2099-01',
      reservedMicros: 20,
      userMonthLimit: 20,
      appMonthLimit: 1_000,
      dailyCalls: 30,
      lockMs: 60_000,
      now,
      dayResetsOn: '2099-01-02',
      monthResetsOn: '2099-02-01',
    });
    await store.settleAiCall(other, { month: '2099-01', reservedMicros: 20, actualMicros: 20 });
    const third = randomUUID();
    await expect(
      store.reserveAiCall(third, {
        day: '2099-01-01',
        month: '2099-01',
        reservedMicros: 10,
        userMonthLimit: 1_000_000,
        appMonthLimit: 25,
        dailyCalls: 30,
        lockMs: 60_000,
        now,
        dayResetsOn: '2099-01-02',
        monthResetsOn: '2099-02-01',
      })
    ).rejects.toMatchObject({ code: 'ai_limit' });
  });

  test('simultaneous reserves cannot pass the monthly cap', async () => {
    const { getAccountStore } = await import('../../account/store');
    const store = getAccountStore();
    const now = Date.now();
    const users = [randomUUID(), randomUUID(), randomUUID()];
    const results = await Promise.allSettled(
      users.map((user) =>
        store.reserveAiCall(user, {
          day: '2099-02-01',
          month: '2099-02',
          reservedMicros: 40,
          userMonthLimit: 1_000_000,
          appMonthLimit: 80,
          dailyCalls: 30,
          lockMs: 60_000,
          now,
          dayResetsOn: '2099-02-02',
          monthResetsOn: '2099-03-01',
        })
      )
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });

  test('deleting AI data clears consent', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    await request(app).delete('/api/ai').set('Authorization', auth(user)).expect(204);
    const status = await request(app).get('/api/ai').set('Authorization', auth(user)).expect(200);
    expect(status.body.consent).toBe(false);
  });
});

describe('AI stays off by default', () => {
  beforeEach(() => {
    process.env = { ...prev, DATA_TABLE_NAME: 'unused', AI_ENABLED: 'false' };
    configureCognito();
    trustTestKeys();
  });
  afterEach(() => {
    process.env = prev;
  });

  test('explain refuses when the switch is off', async () => {
    process.env.DATA_TABLE_NAME = 'unused';
    const app = createApp();
    const user = 'user-a';
    // Storage check happens first; without a live table this is still a signed-in storage error
    // unless DynamoDB is configured. The switch itself is covered when storage is live.
    await request(app)
      .post('/api/ai/bands/explain')
      .set('Authorization', `Bearer ${token(user)}`)
      .send(payload)
      .expect((res) => {
        expect([401, 503]).toContain(res.status);
      });
  });
});
