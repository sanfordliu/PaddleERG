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

const easy = (seconds: number, why: string) => ({
  blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: seconds }] }],
  why,
});

function modelReply() {
  return {
    text: JSON.stringify({
      workouts: [
        easy(20 * 60, 'An easy session that fits today.'),
        easy(15 * 60, 'A shorter easy session.'),
        easy(18 * 60, 'Another easy session.'),
      ],
    }),
    inputTokens: 80,
    outputTokens: 80,
  };
}

function fake(complete: ModelClient['complete']): ModelClient {
  return { complete };
}

(endpoint ? describe : describe.skip)('AI workout routes with DynamoDB Local', () => {
  const table = `ai-workouts-${randomUUID()}`;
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
    setModelClient(fake(async () => modelReply()));
  });

  afterEach(() => setModelClient(null));

  test('generate needs a signed-in user', async () => {
    await request(app).post('/api/ai/workouts/generate').send({}).expect(401);
  });

  test('AI stays hidden until the user turns it on', async () => {
    const user = randomUUID();
    await request(app)
      .post('/api/ai/workouts/generate')
      .set('Authorization', auth(user))
      .send({})
      .expect(403);
  });

  test('valid drafts become named workouts with code-set paces', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    await request(app)
      .put('/api/training')
      .set('Authorization', auth(user))
      .send({
        bands: { Kayaking: { value: 150, evidenceAt: 1 } },
        since: {},
        applied: {},
        asking: {},
      });
    await request(app)
      .put('/api/settings')
      .set('Authorization', auth(user))
      .send({ stravaSportType: 'Kayaking' });
    const created = await request(app)
      .post('/api/ai/workouts/generate')
      .set('Authorization', auth(user))
      .send({})
      .expect(200);
    expect(created.body.workouts).toHaveLength(3);
    expect(created.body.fallback).toBe(false);
    for (const offer of created.body.workouts) {
      expect(offer.workout.name).toBeTruthy();
      expect(offer.workout.name).not.toBe(offer.why);
      expect(offer.draft.why).toBe(offer.why);
      expect(offer.source).toBe('ai');
    }
  });

  test('the model request has no names, IDs, Strava data or samples', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    let seen = '';
    setModelClient(
      fake(async (req) => {
        seen = `${req.system}\n${req.user}`;
        return modelReply();
      })
    );
    await request(app)
      .post('/api/ai/workouts/generate')
      .set('Authorization', auth(user))
      .send({})
      .expect(200);
    const userPayload = seen.slice(seen.lastIndexOf('{'));
    expect(userPayload).not.toMatch(/strava|@|birthYear|samples|accountId|userId/i);
  });

  test('workout generation reads free-form goal text', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    await request(app)
      .put('/api/goals')
      .set('Authorization', auth(user))
      .send({ text: 'Finish a 5 km paddle this summer.' })
      .expect(200);
    let seen = '';
    setModelClient(
      fake(async (req) => {
        seen = req.user;
        return modelReply();
      })
    );
    await request(app)
      .post('/api/ai/workouts/generate')
      .set('Authorization', auth(user))
      .send({})
      .expect(200);
    expect(seen).toContain('Finish a 5 km paddle this summer.');
    expect(seen).not.toContain('minutesPerSession');
  });

  test('a bad reply is retried once, then a built-in workout is offered', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    let calls = 0;
    setModelClient(
      fake(async () => {
        calls += 1;
        return { text: '{"workouts":[]}', inputTokens: 10, outputTokens: 10 };
      })
    );
    const created = await request(app)
      .post('/api/ai/workouts/generate')
      .set('Authorization', auth(user))
      .send({})
      .expect(200);
    expect(calls).toBe(2);
    expect(created.body.fallback).toBe(true);
    expect(created.body.workouts.length).toBeGreaterThan(0);
    expect(created.body.workouts[0].source).toBe('built-in');
  });

  test('an AI workout keeps its draft in the account library', async () => {
    const user = randomUUID();
    const workout = {
      version: 1,
      id: 'ai-saved-01',
      name: '20:00 at 2:56',
      blocks: [
        {
          repeat: 1,
          steps: [{ kind: 'paddle', end: { type: 'time', seconds: 1200 }, target: { type: 'pace', secondsPer500m: 176 } }],
        },
      ],
      skipLastRest: true,
    };
    const draft = easy(1200, 'Easy aerobic work.');
    await request(app)
      .put('/api/library/ai-saved-01')
      .set('Authorization', auth(user))
      .send({
        workout,
        ai: { draft, edited: false, thresholdPaceSecondsPer500m: 150 },
      })
      .expect(200);
    const listed = await request(app).get('/api/library').set('Authorization', auth(user)).expect(200);
    expect(listed.body.workouts[0].workout).toMatchObject({ id: 'ai-saved-01', name: '20:00 at 2:56' });
    expect(listed.body.workouts[0].ai.edited).toBe(false);
    expect(listed.body.workouts[0].ai.draft.why).toBe('Easy aerobic work.');

    const other = randomUUID();
    const hidden = await request(app).get('/api/library').set('Authorization', auth(other)).expect(200);
    expect(hidden.body.workouts).toEqual([]);
  });
});
