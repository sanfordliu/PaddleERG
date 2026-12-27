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

function fake(complete: ModelClient['complete']): ModelClient {
  return { complete };
}

function pick(label = 'A') {
  return {
    text: `${label}\nThis session fits today’s load and recent training.`,
    inputTokens: 40,
    outputTokens: 20,
  };
}

(endpoint ? describe : describe.skip)('AI today workout routes with DynamoDB Local', () => {
  const table = `ai-today-${randomUUID()}`;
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
    setModelClient(fake(async () => pick('A')));
  });

  afterEach(() => setModelClient(null));

  const body = {
    feeling: 'good',
    otherTraining: 'none',
    workoutIds: ['builtin-easy-20', 'builtin-steady-20', 'builtin-easy-30'],
  };

  test('today pick needs a signed-in user', async () => {
    await request(app).post('/api/ai/workouts/today').send(body).expect(401);
  });

  test('AI stays hidden until the user turns it on', async () => {
    const user = randomUUID();
    await request(app)
      .post('/api/ai/workouts/today')
      .set('Authorization', auth(user))
      .send(body)
      .expect(403);
  });

  test('the model may only return a shortlist label', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    const chosen = await request(app)
      .post('/api/ai/workouts/today')
      .set('Authorization', auth(user))
      .send(body)
      .expect(200);
    expect(chosen.body.source).toBe('ai');
    expect(chosen.body.label).toBe('A');
    expect(chosen.body.workout.id).toBe('builtin-easy-20');
    expect(chosen.body.reason).toMatch(/fits/);
  });

  test('the model request has no workout names, IDs, Strava data or samples', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    let seen = '';
    setModelClient(
      fake(async (req) => {
        seen = `${req.system}\n${req.user}`;
        return pick('A');
      })
    );
    await request(app)
      .post('/api/ai/workouts/today')
      .set('Authorization', auth(user))
      .send(body)
      .expect(200);
    const userPayload = seen.slice(seen.lastIndexOf('{'));
    expect(userPayload).not.toMatch(/Easy 20 minutes|builtin-easy-20|strava|@|birthYear|samples|accountId|userId/i);
  });

  test('a bad reply is retried once, then a built-in workout is offered', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    let calls = 0;
    setModelClient(
      fake(async () => {
        calls += 1;
        return { text: 'Please do workout Z at 2:10 /500m.', inputTokens: 10, outputTokens: 10 };
      })
    );
    const chosen = await request(app)
      .post('/api/ai/workouts/today')
      .set('Authorization', auth(user))
      .send(body)
      .expect(200);
    expect(calls).toBe(2);
    expect(chosen.body.fallback).toBe(true);
    expect(chosen.body.source).toBe('built-in');
    expect(chosen.body.workout).toBeTruthy();
  });

  test('warning signs return rest and no workout', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    const chosen = await request(app)
      .post('/api/ai/workouts/today')
      .set('Authorization', auth(user))
      .send({ ...body, feeling: 'chest-pain' })
      .expect(200);
    expect(chosen.body.restOnly).toBe(true);
    expect(chosen.body.medicalHelp).toBe(true);
    expect(chosen.body.workout).toBeNull();
  });

  test('another user cannot pick from this library', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    await request(app)
      .put('/api/library/saved-easy-01')
      .set('Authorization', auth(user))
      .send({
        workout: {
          version: 1,
          id: 'saved-easy-01',
          name: 'Private name',
          blocks: [{ repeat: 1, steps: [{ kind: 'paddle', end: { type: 'time', seconds: 1200 }, target: null }] }],
          skipLastRest: true,
        },
      })
      .expect(200);
    const other = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(other)).send({ enabled: true });
    const chosen = await request(app)
      .post('/api/ai/workouts/today')
      .set('Authorization', auth(other))
      .send({ feeling: 'good', otherTraining: 'none', workoutIds: ['saved-easy-01'] })
      .expect(200);
    expect(chosen.body.workout?.id).not.toBe('saved-easy-01');
  });
});
