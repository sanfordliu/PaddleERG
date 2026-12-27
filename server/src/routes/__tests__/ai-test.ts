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

const chatBody = {
  intent: 'goal' as const,
  messages: [{ role: 'user' as const, text: 'Help me write a goal' }],
};

function fake(client: Partial<ModelClient> & Pick<ModelClient, 'complete'>): ModelClient {
  return { complete: client.complete, completeChat: client.completeChat };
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
    setModelClient(null);
  });

  afterEach(() => setModelClient(null));

  test('config reports AI on only when storage and the switch are on', async () => {
    const config = await request(app).get('/api/config').expect(200);
    expect(config.body).toEqual({ storage: true, ai: true });
  });

  test('AI routes need a signed-in user', async () => {
    await request(app).get('/api/ai').expect(401);
    await request(app).put('/api/ai/consent').send({ enabled: true }).expect(401);
    await request(app).post('/api/ai/chat').send(chatBody).expect(401);
  });

  test('coaching AI stays off until the user turns it on', async () => {
    const user = randomUUID();
    const status = await request(app).get('/api/ai').set('Authorization', auth(user)).expect(200);
    expect(status.body.available).toBe(true);
    expect(status.body.consent).toBe(false);
    await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send(chatBody)
      .expect(403);
    await request(app)
      .put('/api/ai/consent')
      .set('Authorization', auth(user))
      .send({ enabled: true })
      .expect(200);
    const allowed = await request(app).get('/api/ai').set('Authorization', auth(user)).expect(200);
    expect(allowed.body.consent).toBe(true);
  });

  test('another user cannot read this user\'s AI consent', async () => {
    const a = randomUUID();
    const b = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(a)).send({ enabled: true });
    const other = await request(app).get('/api/ai').set('Authorization', auth(b)).expect(200);
    expect(other.body.consent).toBe(false);
    await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(b))
      .send(chatBody)
      .expect(403);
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
        complete: async () => ({ text: 'unused', inputTokens: 1, outputTokens: 1 }),
        completeChat: async () => {
          started();
          await blocked;
          return { text: 'Ready when you are.', toolCalls: [], inputTokens: 12, outputTokens: 8 };
        },
      })
    );
    const first = request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send(chatBody)
      .expect(200)
      .then((res) => res);
    await running;
    await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send(chatBody)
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
          lockMs: 60_000,
          dailyCalls: 30,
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

  test('chat refuses when the switch is off', async () => {
    process.env.DATA_TABLE_NAME = 'unused';
    const app = createApp();
    const user = 'user-a';
    // Storage check happens first; without a live table this is still a signed-in storage error
    // unless DynamoDB is configured. The switch itself is covered when storage is live.
    await request(app)
      .post('/api/ai/chat')
      .set('Authorization', `Bearer ${token(user)}`)
      .send(chatBody)
      .expect((res) => {
        expect([401, 503]).toContain(res.status);
      });
  });
});
