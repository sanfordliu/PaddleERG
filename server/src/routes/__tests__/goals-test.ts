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
import { createApp } from '../../app';

const prev = { ...process.env };
const endpoint = process.env.DATA_TEST_ENDPOINT;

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
    resetAccountStoreCache();
  });

  test('goals routes need a signed-in user', async () => {
    await request(app).get('/api/goals').expect(401);
    await request(app).put('/api/goals').send({ text: 'Race a 5 km' }).expect(401);
  });

  test('free-form goal text is stored and can change', async () => {
    const user = randomUUID();
    const saved = await request(app)
      .put('/api/goals')
      .set('Authorization', auth(user))
      .send({ text: 'Build a steady 10 km base this winter.' })
      .expect(200);
    expect(saved.body.text).toBe('Build a steady 10 km base this winter.');

    const changed = await request(app)
      .put('/api/goals')
      .set('Authorization', auth(user))
      .send({ text: 'Finish a 5 km paddle.', version: saved.body.version })
      .expect(200);
    expect(changed.body.text).toBe('Finish a 5 km paddle.');

    const after = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
    expect(after.body.text).toBe('Finish a 5 km paddle.');
    expect(after.body.confirmed).toBeUndefined();
    expect(after.body.conversation).toBeUndefined();
  });

  test('another user cannot read a saved goal', async () => {
    const a = randomUUID();
    const b = randomUUID();
    await request(app)
      .put('/api/goals')
      .set('Authorization', auth(a))
      .send({ text: 'Finish a 5 km paddle' })
      .expect(200);
    const other = await request(app).get('/api/goals').set('Authorization', auth(b)).expect(200);
    expect(other.body.text).toBeNull();
  });

  test('the old goals conversation and generate routes are gone', async () => {
    const user = randomUUID();
    await request(app)
      .post('/api/ai/goals/turn')
      .set('Authorization', auth(user))
      .send({ statement: 'Race a 5 km' })
      .expect(404);
    await request(app).delete('/api/ai/goals/conversation').set('Authorization', auth(user)).expect(404);
    await request(app).post('/api/ai/workouts/generate').set('Authorization', auth(user)).send({}).expect(404);
  });

  test('deleting AI data removes the saved goal', async () => {
    const user = randomUUID();
    await request(app)
      .put('/api/goals')
      .set('Authorization', auth(user))
      .send({ text: 'Finish a 5 km paddle' })
      .expect(200);
    await request(app).delete('/api/ai').set('Authorization', auth(user)).expect(204);
    const after = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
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
