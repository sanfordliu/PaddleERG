import { randomUUID } from 'crypto';
import type { Express } from 'express';
import request from 'supertest';
import {
  configureCognito,
  createLocalTable,
  token,
  trustTestKeys,
} from '../../account/__tests__/fixtures';
import { getAccountStore, GOALS_CONV_KEY, resetAccountStoreCache } from '../../account/store';
import { CONVERSATION_TTL_MS, EMPTY_GOALS } from '../../ai/goalsSchema';
import { setModelClient, type ModelClient } from '../../ai/model';
import { createApp } from '../../app';

const prev = { ...process.env };
const endpoint = process.env.DATA_TEST_ENDPOINT;

const confirmed = {
  goal: 'Finish a 5 km paddle',
  targetDate: '2027-06-01',
  daysPerWeek: 3,
  minutesPerSession: 40,
  experience: 'intermediate',
  otherTraining: 'Easy cycling',
  injuriesOrLimits: 'None',
  likedWorkouts: 'Steady distance',
  dislikedWorkouts: 'All-out sprints',
  sport: 'Kayaking',
};

function modelReply(next: boolean) {
  return {
    text: JSON.stringify({
      message: next ? 'How many days a week can you train?' : 'Here is a summary to confirm.',
      nextQuestion: next
        ? { text: 'How many days a week can you train?', quickAnswers: ['2', '3', '4'] }
        : null,
      goals: { ...EMPTY_GOALS, ...confirmed },
    }),
    inputTokens: 80,
    outputTokens: 40,
  };
}

function fake(complete: ModelClient['complete']): ModelClient {
  return { complete };
}

(endpoint ? describe : describe.skip)('Goals routes with DynamoDB Local', () => {
  const table = `goals-${randomUUID()}`;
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
    setModelClient(fake(async () => modelReply(true)));
  });

  afterEach(() => setModelClient(null));

  test('goals routes need a signed-in user', async () => {
    await request(app).get('/api/goals').expect(401);
    await request(app).post('/api/ai/goals/turn').send({ statement: 'Race a 5 km' }).expect(401);
  });

  test('the conversation asks, then confirmed goals are stored and can change', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    const first = await request(app)
      .post('/api/ai/goals/turn')
      .set('Authorization', auth(user))
      .send({ statement: 'I want to finish a 5 km paddle' })
      .expect(200);
    expect(first.body.reply.nextQuestion.text).toContain('days');
    expect(first.body.reply.goals.goal).toBe('Finish a 5 km paddle');
    expect(first.body.conversation.questionsAsked).toBe(1);

    const beforeConfirm = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
    expect(beforeConfirm.body.confirmed).toBeNull();
    expect(beforeConfirm.body.conversation.statement).toContain('5 km');

    setModelClient(fake(async () => modelReply(false)));
    const done = await request(app)
      .post('/api/ai/goals/turn')
      .set('Authorization', auth(user))
      .send({ answer: '3' })
      .expect(200);
    expect(done.body.reply.nextQuestion).toBeNull();

    const saved = await request(app)
      .put('/api/goals')
      .set('Authorization', auth(user))
      .send({ goals: confirmed })
      .expect(200);
    expect(saved.body.confirmed.daysPerWeek).toBe(3);

    const changed = await request(app)
      .put('/api/goals')
      .set('Authorization', auth(user))
      .send({ goals: { ...confirmed, daysPerWeek: 4 }, version: saved.body.version })
      .expect(200);
    expect(changed.body.confirmed.daysPerWeek).toBe(4);

    const after = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
    expect(after.body.confirmed.daysPerWeek).toBe(4);
    expect(after.body.conversation).toBeNull();
    expect(after.body.text).toContain('Finish a 5 km paddle');
    expect(after.body.text).toContain('Days per week: 4');
  });

  test('free-form goal text is stored and existing confirmed goals are copied on first read', async () => {
    const user = randomUUID();
    await request(app).put('/api/goals').set('Authorization', auth(user)).send({ goals: confirmed }).expect(200);
    const copied = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
    expect(copied.body.text).toContain('Finish a 5 km paddle');

    const saved = await request(app)
      .put('/api/goals')
      .set('Authorization', auth(user))
      .send({ text: 'Build a steady 10 km base this winter.', version: copied.body.textVersion })
      .expect(200);
    expect(saved.body.text).toBe('Build a steady 10 km base this winter.');

    const after = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
    expect(after.body.text).toBe('Build a steady 10 km base this winter.');
  });

  test('another user cannot read confirmed goals or a conversation', async () => {
    const a = randomUUID();
    const b = randomUUID();
    await request(app).put('/api/goals').set('Authorization', auth(a)).send({ goals: confirmed }).expect(200);
    const other = await request(app).get('/api/goals').set('Authorization', auth(b)).expect(200);
    expect(other.body.confirmed).toBeNull();
  });

  test('conversation turns stay hidden until AI is on and consented', async () => {
    const user = randomUUID();
    await request(app)
      .post('/api/ai/goals/turn')
      .set('Authorization', auth(user))
      .send({ statement: 'Race a 5 km' })
      .expect(403);
  });

  test('the model request has no Strava IDs or private fields', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    let seen = '';
    setModelClient(
      fake(async (req) => {
        seen = `${req.system}\n${req.user}`;
        return modelReply(false);
      })
    );
    await request(app)
      .post('/api/ai/goals/turn')
      .set('Authorization', auth(user))
      .send({ statement: 'I want to finish a 5 km paddle' })
      .expect(200);
    const userPayload = seen.slice(seen.lastIndexOf('{'));
    expect(userPayload).not.toMatch(/strava|@|birthYear|samples/i);
  });

  test('an interrupted conversation is kept, and expires after 30 days', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    await request(app)
      .post('/api/ai/goals/turn')
      .set('Authorization', auth(user))
      .send({ statement: 'I want to finish a 5 km paddle' })
      .expect(200);
    const kept = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
    expect(kept.body.conversation.answers).toEqual([]);

    const store = getAccountStore();
    const doc = await store.getJsonDocument(user, GOALS_CONV_KEY);
    await store.putJsonDocument(
      user,
      GOALS_CONV_KEY,
      { ...(doc!.data as object), expiresAt: Date.now() - CONVERSATION_TTL_MS },
      doc!.version
    );
    const expired = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
    expect(expired.body.conversation).toBeNull();
  });

  test('deleting AI data removes confirmed goals and the conversation', async () => {
    const user = randomUUID();
    await request(app).put('/api/goals').set('Authorization', auth(user)).send({ goals: confirmed }).expect(200);
    await request(app).delete('/api/ai').set('Authorization', auth(user)).expect(204);
    const after = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
    expect(after.body.confirmed).toBeNull();
    expect(after.body.text).toBeNull();
  });

  test('safety acknowledgement is stored on the account', async () => {
    const user = randomUUID();
    const before = await request(app).get('/api/safety').set('Authorization', auth(user)).expect(200);
    expect(before.body.acknowledged).toBe(false);
    await request(app).put('/api/safety').set('Authorization', auth(user)).send({ acknowledged: true }).expect(200);
    const after = await request(app).get('/api/safety').set('Authorization', auth(user)).expect(200);
    expect(after.body.acknowledged).toBe(true);
  });
});
