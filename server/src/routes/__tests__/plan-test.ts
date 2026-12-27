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

(endpoint ? describe : describe.skip)('Workout plan with DynamoDB Local', () => {
  const table = `plan-${randomUUID()}`;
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
      BEDROCK_MODEL_ID: 'nvidia.nemotron-super-3-120b',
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

  test('plan routes need a signed-in user', async () => {
    await request(app).get('/api/plan').expect(401);
    await request(app).post('/api/plan/accept').expect(401);
  });

  test('a short plan goal asks a question, then proposes a plan that is saved only after accept', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });

    const asked = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'plan', messages: [{ role: 'user', text: '500 m in 2 mins' }] })
      .expect(200);
    expect(asked.body.proposedPlan).toBeNull();
    expect(asked.body.question.choices.length).toBeGreaterThan(1);

    const timed = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({
        intent: 'plan',
        messages: [
          { role: 'user', text: '500 m in 2 mins' },
          { role: 'assistant', text: asked.body.question.prompt },
          { role: 'user', text: 'About 8 weeks' },
        ],
      })
      .expect(200);
    expect(timed.body.proposedPlan).toBeNull();
    expect(timed.body.question.prompt).toMatch(/days a week/i);

    const proposed = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({
        intent: 'plan',
        messages: [
          { role: 'user', text: '500 m in 2 mins' },
          { role: 'assistant', text: asked.body.question.prompt },
          { role: 'user', text: 'About 8 weeks' },
          { role: 'assistant', text: timed.body.question.prompt },
          { role: 'user', text: 'Three times a week' },
        ],
      })
      .expect(200);
    expect(proposed.body.proposedPlan.sessions.length).toBeGreaterThan(2);
    expect(proposed.body.proposedPlan.accepted).toBe(false);

    const before = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
    expect(before.body.plan).toBeNull();

    const accepted = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    expect(accepted.body.plan.accepted).toBe(true);
    expect(accepted.body.plan.nextIndex).toBe(0);

    const stored = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
    expect(stored.body.plan.goal).toBeTruthy();
    const firstId = stored.body.plan.sessions[0].id as string;

    const other = randomUUID();
    const hidden = await request(app).get('/api/plan').set('Authorization', auth(other)).expect(200);
    expect(hidden.body.plan).toBeNull();

    const advanced = await request(app)
      .post('/api/plan/advance')
      .set('Authorization', auth(user))
      .send({ sessionId: firstId })
      .expect(200);
    expect(advanced.body.plan.nextIndex).toBe(1);

    await request(app).delete('/api/ai').set('Authorization', auth(user)).expect(204);
    const gone = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
    expect(gone.body.plan).toBeNull();
  });

  test('accepted plan paces recalculate from the current threshold', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    await request(app)
      .put('/api/settings')
      .set('Authorization', auth(user))
      .send({ stravaSportType: 'Kayaking' })
      .expect(200);
    await request(app)
      .put('/api/training')
      .set('Authorization', auth(user))
      .send({ bands: { Kayaking: { value: 140, evidenceAt: Date.now() } } })
      .expect(200);

    await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({
        intent: 'plan',
        messages: [{ role: 'user', text: 'Paddle 500 m in 2:00 in about 8 weeks, three times a week' }],
      })
      .expect(200);
    const accepted = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    const easy = accepted.body.plan.sessions[0].workout.blocks[0].steps[0].target.secondsPer500m;
    expect(easy).toBe(165);

    const training = await request(app).get('/api/training').set('Authorization', auth(user)).expect(200);
    await request(app)
      .put('/api/training')
      .set('Authorization', auth(user))
      .send({
        bands: { Kayaking: { value: 130, evidenceAt: Date.now() } },
        version: training.body.version,
      })
      .expect(200);

    const updated = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
    expect(updated.body.plan.pacesUpdated).toBe(true);
    expect(updated.body.plan.previousThresholdPaceSecondsPer500m).toBe(140);
    expect(updated.body.plan.thresholdPaceSecondsPer500m).toBe(130);
    expect(updated.body.plan.sessions[0].workout.blocks[0].steps[0].target.secondsPer500m).toBe(153);
  });
});
