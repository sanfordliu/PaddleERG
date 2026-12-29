import { randomUUID } from 'crypto';
import type { Express } from 'express';
import request from 'supertest';
import {
  configureCognito,
  createLocalTable,
  token,
  trustTestKeys,
} from '../../account/__tests__/fixtures';
import { getAccountStore, GOAL_PLAN_KEY, resetAccountStoreCache } from '../../account/store';
import { writeProposedPlan, type StoredPlan } from '../../ai/plan';
import { createApp } from '../../app';

const prev = { ...process.env };
const endpoint = process.env.DATA_TEST_ENDPOINT;

(endpoint ? describe : describe.skip)('Saved training plans with DynamoDB Local', () => {
  const table = `plans-${randomUUID()}`;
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
    };
    delete process.env.DATA_ROLE_ARN;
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

  const draft = {
    blocks: [{ repeat: 1, steps: [{ effort: 'easy' as const, endsBy: 'time' as const, amount: 1200 }] }],
    why: 'Easy session.',
  };

  async function propose(user: string, goal: string, target?: { mode: 'new' } | { mode: 'edit'; planId: string }) {
    return writeProposedPlan(
      user,
      {
        goal,
        trainingPlan: `${goal} training overview.`,
        weeks: 2,
        daysPerWeek: 2,
        sessions: Array.from({ length: 4 }, () => ({ draft })),
      },
      target
    );
  }

  test('plan list routes need a signed-in user', async () => {
    await request(app).get('/api/plans').expect(401);
  });

  test('a legacy single plan becomes the first saved plan', async () => {
    const user = randomUUID();
    await propose(user, 'Paddle 500 m in 2:00');
    const accepted = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    const store = getAccountStore();
    const legacy = (await store.getJsonDocument(user, GOAL_PLAN_KEY))!;
    const plan = legacy.data as StoredPlan;
    await store.deleteDocument(user, 'GOALS#plans');
    if (plan.id) await store.deleteDocument(user, `GOALS#plan#${plan.id}`);
    await store.putJsonDocument(
      user,
      GOAL_PLAN_KEY,
      { ...plan, id: undefined },
      ((await store.getJsonDocument(user, GOAL_PLAN_KEY)) ?? legacy).version
    );

    const listed = await request(app).get('/api/plans').set('Authorization', auth(user)).expect(200);
    expect(listed.body.plans).toHaveLength(1);
    expect(listed.body.activeId).toBe(listed.body.plans[0].id);
    expect(listed.body.plans[0]).toMatchObject({ active: true, goal: accepted.body.plan.goal, nextIndex: 0 });
    const home = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
    expect(home.body.plan.id).toBe(listed.body.activeId);
  });

  test('a new plan is saved beside the running plan, and switching keeps progress', async () => {
    const user = randomUUID();
    await propose(user, 'Paddle 500 m in 2:00');
    const first = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    const firstId = first.body.plan.sessions[0].id as string;
    await request(app)
      .post('/api/plan/advance')
      .set('Authorization', auth(user))
      .send({ sessionId: firstId })
      .expect(200);

    await propose(user, 'Build endurance for a long coastal paddle', { mode: 'new' });
    const stillFirst = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
    expect(stillFirst.body.plan.goal).toBe(first.body.plan.goal);
    expect(stillFirst.body.plan.nextIndex).toBe(1);

    const second = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    expect(second.body.plan.goal).toMatch(/coastal paddle/);
    const listed = await request(app).get('/api/plans').set('Authorization', auth(user)).expect(200);
    expect(listed.body.plans).toHaveLength(2);
    const previous = listed.body.plans.find((plan: { goal: string }) => plan.goal === first.body.plan.goal);
    expect(previous).toMatchObject({ active: false, nextIndex: 1 });
    expect(listed.body.activeId).toBe(second.body.plan.id);

    const switched = await request(app)
      .post(`/api/plans/${previous.id}/activate`)
      .set('Authorization', auth(user))
      .send({})
      .expect(200);
    expect(switched.body.plan.goal).toBe(first.body.plan.goal);
    expect(switched.body.plan.nextIndex).toBe(1);
    const goal = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
    expect(goal.body.text).toBe(first.body.plan.goal);

    await request(app).delete(`/api/plans/${second.body.plan.id}`).set('Authorization', auth(user)).expect(200);
    const afterDelete = await request(app).get('/api/plans').set('Authorization', auth(user)).expect(200);
    expect(afterDelete.body.plans).toHaveLength(1);
    expect(afterDelete.body.activeId).toBe(previous.id);

    await request(app).delete(`/api/plans/${previous.id}`).set('Authorization', auth(user)).expect(200);
    const empty = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
    expect(empty.body.plan).toBeNull();
    const cleared = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
    expect(cleared.body.text).toBeNull();
  });

  test('editing a saved plan that is not running leaves the active plan alone', async () => {
    const user = randomUUID();
    await propose(user, 'Paddle 500 m in 2:00');
    const first = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    await propose(user, 'Build endurance', { mode: 'new' });
    const second = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    await request(app)
      .post(`/api/plans/${first.body.plan.id}/activate`)
      .set('Authorization', auth(user))
      .send({})
      .expect(200);

    await propose(user, 'Build endurance, revised', { mode: 'edit', planId: second.body.plan.id });
    const home = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
    expect(home.body.plan.goal).toBe(first.body.plan.goal);
    const accepted = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    expect(accepted.body.plan.goal).toBe('Build endurance, revised');
    const stillHome = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
    expect(stillHome.body.plan.goal).toBe(first.body.plan.goal);
    const edited = await request(app)
      .get(`/api/plans/${second.body.plan.id}`)
      .set('Authorization', auth(user))
      .expect(200);
    expect(edited.body.plan.goal).toBe('Build endurance, revised');
  });
});
