import { randomUUID } from 'crypto';
import { convertAiDraft, workoutTotals } from '@paddleerg/shared';
import { getAccountStore, GOAL_PLAN_KEY } from '../../account/store';
import type { StoredPlan } from '../../ai/plan';
import type { Express } from 'express';
import request from 'supertest';
import {
  configureCognito,
  createLocalTable,
  token,
  trustTestKeys,
} from '../../account/__tests__/fixtures';
import { resetAccountStoreCache } from '../../account/store';
import { setModelClient, type ModelChatRequest } from '../../ai/model';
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
    setModelClient(null);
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
    expect(asked.body.text).not.toMatch(/I saved what I could/);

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
    expect(proposed.body.text).not.toMatch(/I saved what I could/);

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
    const accepted = await request(app)
      .post('/api/plan/accept')
      .set('Authorization', auth(user))
      .expect(200);
    // Plans saved before baseline testing keep their original pace calculation.
    const store = getAccountStore();
    const doc = (await store.getJsonDocument(user, GOAL_PLAN_KEY))!;
    const legacy = doc.data as StoredPlan;
    const sessions = legacy.sessions.map((session) => {
      const original = session.original ?? session.beforeEasy ?? session.draft;
      const converted = convertAiDraft(original, {
        id: session.id,
        thresholdPaceSecondsPer500m: 140,
      });
      if (!converted.ok) throw new Error('Could not convert legacy session');
      return {
        id: session.id,
        draft: converted.draft,
        workout: converted.workout,
      };
    });
    await store.putJsonDocument(
      user,
      GOAL_PLAN_KEY,
      {
        accepted: true,
        goal: accepted.body.plan.goal,
        weeks: legacy.weeks,
        daysPerWeek: legacy.daysPerWeek,
        sessions,
        nextIndex: 0,
        thresholdPaceSecondsPer500m: 140,
      },
      doc.version
    );
    const initial = await request(app)
      .get('/api/plan')
      .set('Authorization', auth(user))
      .expect(200);
    const easy = initial.body.plan.sessions[0].workout.blocks[0].steps[0].target.secondsPer500m;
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

  const draft = (minutes: number, why = 'A session toward the goal.') => ({
    blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: minutes * 60 }] }],
    why,
  });
  const simple = (minutes: number, why = 'A session toward the goal.') => ({
    steps: [{ effort: 'easy', minutes }],
    why,
  });
  const plan = (minutes: number) => ({
    goal: 'Build a paddling habit',
    daysPerWeek: 3,
    workouts: [simple(minutes), simple(minutes, 'Second session.'), simple(minutes, 'Third session.')],
    repeat: 2,
  });

  function scripted(handler: (input: ModelChatRequest, step: number) => {
    text?: string;
    calls?: { name: string; input: unknown }[];
    stopReason?: string;
  }) {
    const requests: ModelChatRequest[] = [];
    setModelClient({
      async complete() {
        return { text: '', inputTokens: 1, outputTokens: 1 };
      },
      async completeChat(input) {
        requests.push(JSON.parse(JSON.stringify({ ...input, signal: undefined })));
        const result = handler(input, requests.length);
        return {
          text: result.text ?? '',
          toolCalls: (result.calls ?? []).map((call, index) => ({ id: `call-${requests.length}-${index}`, ...call })),
          stopReason: result.stopReason,
          inputTokens: 8,
          outputTokens: 4,
        };
      },
    });
    return requests;
  }

  async function consentedUser() {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    return user;
  }

  afterEach(() => setModelClient(null));

  test.each(['plan', 'workout', 'goal'] as const)('%s chat lets the model answer the first message', async (intent) => {
    const user = await consentedUser();
    const requests = scripted(() => ({ text: 'What would you like to work on?' }));
    const reply = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({
        intent,
        messages: [
          { role: 'assistant', text: 'Hello.' },
          { role: 'user', text: 'help' },
        ],
      })
      .expect(200);
    expect(requests).toHaveLength(1);
    expect(requests[0].messages).toEqual([{ role: 'user', text: 'help' }]);
    expect(reply.body).toMatchObject({
      text: 'What would you like to work on?',
      question: null,
      proposedPlan: null,
      proposedWorkout: null,
      savedWorkoutIds: [],
    });
  });

  test('the model revises a plan using the current proposal and the athlete accepts it', async () => {
    const user = await consentedUser();
    const messages: { role: 'user' | 'assistant'; text: string }[] = [];
    const send = async (text: string) => {
      messages.push({ role: 'user', text });
      const reply = await request(app)
        .post('/api/ai/chat')
        .set('Authorization', auth(user))
        .send({ intent: 'plan', messages })
        .expect(200);
      messages.push({ role: 'assistant', text: reply.body.text });
      return reply.body;
    };

    let requests = scripted((_, step) =>
      step === 1 ? { calls: [{ name: 'write_plan', input: plan(12) }] } : { text: 'Here are your 12-minute workouts.' }
    );
    const first = await send('Build a paddling habit');
    expect(first.proposedPlan).toMatchObject({ accepted: false, sessionCount: 6, weeks: 2, daysPerWeek: 3 });
    expect(requests[1].messages.at(-1)).toMatchObject({
      role: 'tool',
      name: 'write_plan',
      result: { status: 'proposed', sessionCount: 6 },
    });

    requests = scripted((_, step) =>
      step === 1
        ? { calls: [{ name: 'write_plan', input: JSON.stringify(plan(20)) }] }
        : { text: 'I changed every workout to 20 minutes.' }
    );
    const changed = await send('Make the workouts 20 minutes.');
    expect(requests[0].system).toContain('"steps":[{"effort":"easy","minutes":12}]');
    expect(requests[0].system).toContain('"totalMinutes":12');
    expect(requests[0].system).toContain('"repeat":2');
    expect(requests[0].messages.at(-1)).toEqual({ role: 'user', text: 'Make the workouts 20 minutes.' });
    expect(changed.text).toBe('I changed every workout to 20 minutes.');
    expect(changed.proposedPlan.sessions).toHaveLength(6);
    expect(changed.proposedPlan.sessions[0].workout.coaching.test).toBe('standard');
    for (const session of changed.proposedPlan.sessions.slice(1)) {
      expect(session.workout.blocks[0].steps[0].end).toEqual({
        type: 'time',
        seconds: 1200,
      });
    }
    const before = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
    expect(before.body.plan).toBeNull();

    const accepted = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    expect(accepted.body.plan.sessions[0].id).toBe(changed.proposedPlan.sessions[0].id);

    scripted((_, step) =>
      step === 1 ? { calls: [{ name: 'write_plan', input: plan(25) }] } : { text: 'Here is a replacement.' }
    );
    const replacement = await send('Make them 25 minutes.');
    const active = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
    expect(active.body.plan.sessions[0].id).toBe(accepted.body.plan.sessions[0].id);
    const replaced = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    expect(replaced.body.plan.sessions[0].id).toBe(replacement.proposedPlan.sessions[0].id);
  });

  test('invalid and truncated plans return to the model without dropping workouts', async () => {
    const user = await consentedUser();
    const bad = plan(20);
    bad.workouts[1] = { steps: [], why: '' };
    const requests = scripted((_, step) => {
      if (step === 1) return { calls: [{ name: 'write_plan', input: plan(12) }], stopReason: 'max_tokens' };
      if (step === 2) return { calls: [{ name: 'write_plan', input: bad }] };
      if (step === 3) return { calls: [{ name: 'write_plan', input: plan(45) }] };
      if (step < 9) return { calls: [{ name: 'read_activity', input: {} }] };
      if (step === 9) return { calls: [{ name: 'write_plan', input: plan(20) }] };
      return { text: 'Here is your plan.' };
    });
    const reply = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'plan', messages: [{ role: 'user', text: 'Plan 20 minute workouts' }] })
      .expect(200);
    const errorAt = (index: number) => JSON.stringify(requests[index].messages.at(-1));
    expect(errorAt(1)).toContain('output limit');
    expect(errorAt(2)).toContain('workouts[1]');
    expect(errorAt(3)).toContain('30 minutes');
    expect(requests).toHaveLength(10);
    expect(reply.body.proposedPlan.sessionCount).toBe(6);
    expect(reply.body.proposedPlan.sessions[0].workout.coaching.test).toBe('standard');
    expect(reply.body.proposedPlan.sessions[2].draft).toEqual({ ...draft(20), why: 'Third session.' });
  });

  test.each(['error', 'loop', 'invalid'] as const)('plan chat does not invent a plan after failure (%s)', async (mode) => {
    const user = await consentedUser();
    scripted((_, step) =>
      step === 1 ? { calls: [{ name: 'write_plan', input: plan(12) }] } : { text: 'Initial plan.' }
    );
    const initial = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'plan', messages: [{ role: 'user', text: 'Build a paddling habit' }] })
      .expect(200);

    scripted(() => {
      if (mode === 'error') throw new Error('Model unavailable');
      if (mode === 'loop') return { calls: [{ name: 'read_activity', input: {} }] };
      return { calls: [{ name: 'write_plan', input: { goal: 'x', weeks: 1, daysPerWeek: 1, schedule: [] } }] };
    });
    const failed = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'plan', messages: [{ role: 'user', text: 'Make them 20 minutes' }] })
      .expect(200);
    expect(failed.body.proposedPlan).toBeNull();
    expect(failed.body.question).toBeNull();
    expect(failed.body.text).toMatch(/unavailable|could not finish/i);
    expect(failed.body.savedWorkoutIds).toEqual([]);

    const accepted = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    expect(accepted.body.plan.sessions[0].id).toBe(initial.body.proposedPlan.sessions[0].id);
  });

  test('a flat plan preserves intervals, optional explanations, and calculated weeks', async () => {
    const user = await consentedUser();
    const input = {
      goal: 'Build toward 500 m in 2 minutes',
      daysPerWeek: 2,
      workouts: [
        {
          sessions: 4,
          steps: [
            { effort: 'easy', minutes: 3 },
            { effort: 'steady', minutes: 2, repeat: 5, recoveryMinutes: 1, recoveryEffort: 'easy' },
            { effort: 'easy', minutes: 2 },
          ],
        },
        {
          sessions: 4,
          steps: Array.from({ length: 10 }, () => ({ effort: 'easy', minutes: 2 })),
        },
      ],
      repeat: 2,
    };
    let requests = scripted((_, step) =>
      step === 1
        ? { calls: [{ name: 'write_plan', input }] }
        : { text: 'Here is your plan of 20-minute workouts.' }
    );
    const send = (text: string) =>
      request(app)
        .post('/api/ai/chat')
        .set('Authorization', auth(user))
        .send({ intent: 'plan', messages: [{ role: 'user', text }] })
        .expect(200);

    const reply = await send('Make all the workouts 20 minutes.');
    expect(reply.body.proposedPlan).toMatchObject({
      accepted: false,
      weeks: 8,
      daysPerWeek: 2,
      sessionCount: 16,
    });
    expect(reply.body.proposedPlan.sessions[0].workout.coaching.test).toBe('standard');
    expect(reply.body.proposedPlan.sessions[7].workout.coaching.retest).toBe(true);
    for (const [index, session] of reply.body.proposedPlan.sessions.entries()) {
      if (session.workout.coaching.test) {
        expect(workoutTotals(session.workout).seconds).toBe(960);
      } else if (index === 1) {
        expect(workoutTotals(session.workout).seconds).toBe(900);
        expect(session.draft.blocks[0].steps[0].effort).toBe('easy');
      } else {
        expect(workoutTotals(session.workout).seconds).toBe(1200);
        expect(session.draft.why).toBe('');
      }
    }
    expect(requests[0].coachingIntent).toBe('plan');
    expect(requests[0].system).toContain('"profile":');
    expect(requests[0].tools.map((tool) => tool.name)).not.toContain('read_load');
    expect(requests[1].messages.at(-1)).toMatchObject({
      result: {
        status: 'proposed',
        durations: [
          { fromSession: 1, toSession: 1, totalMinutes: 16 },
          { fromSession: 2, toSession: 2, totalMinutes: 15 },
          { fromSession: 3, toSession: 7, totalMinutes: 20 },
          { fromSession: 8, toSession: 8, totalMinutes: 16 },
          { fromSession: 9, toSession: 15, totalMinutes: 20 },
          { fromSession: 16, toSession: 16, totalMinutes: 16 },
        ],
      },
    });

    requests = scripted(() => ({ text: 'Your plan is ready to review.' }));
    await send('What is in my plan?');
    const context = JSON.parse(requests[0].system.split('Athlete context:\n')[1]);
    expect(context.currentPlan.repeat).toBe(2);
    expect(context.currentPlan.workouts[0]).toMatchObject(input.workouts[0]);
  });

  test('plan errors describe only the problem and invalid JSON asks for an array', async () => {
    const user = await consentedUser();
    const requests = scripted((_, step) => {
      if (step === 1) {
        return { calls: [{ name: 'write_plan', input: { goal: 'Paddle', daysPerWeek: 2, workouts: '[{broken' } }] };
      }
      if (step === 2) {
        return {
          calls: [{
            name: 'write_plan',
            input: { goal: 'Paddle', daysPerWeek: 2, workouts: [{ steps: [{ effort: 'easy', minutes: -1 }] }] },
          }],
        };
      }
      if (step === 3) {
        return {
          calls: [
            {
              name: 'write_plan',
              input: {
                goal: 'Paddle',
                daysPerWeek: 2,
                workouts: [
                  { steps: [{ effort: 'easy', minutes: 15 }] },
                  { steps: [{ effort: 'easy', minutes: 15 }] },
                  { steps: [{ effort: 'easy', meters: 500 }] },
                ],
              },
            },
          ],
        };
      }
      return { text: 'Here is your plan.' };
    });
    const reply = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'plan', messages: [{ role: 'user', text: 'Plan 20 minute workouts' }] })
      .expect(200);
    const errorAt = (index: number) => JSON.stringify(requests[index].messages.at(-1));
    expect(errorAt(1)).toContain('Send workouts directly as a JSON array');
    expect(errorAt(2)).toContain('positive number of minutes');
    expect(errorAt(2)).not.toContain('threshold pace');
    expect(errorAt(3)).toContain('"status":"proposed"');
    expect(reply.body.proposedPlan.sessionCount).toBe(3);
    expect(reply.body.proposedPlan.sessions[2].workout.blocks[0].steps[0]).toMatchObject({
      end: { type: 'distance', meters: 500 },
      target: null,
    });
    expect(JSON.stringify(requests[3].messages)).not.toContain('broken');
  });

  test.each([true, false])('a garbled final reply is retried (retry succeeds: %s)', async (recovers) => {
    const user = await consentedUser();
    const garbled = 'I…….”\n\n' + Array.from({ length: 12 }, (_, i) => (i % 2 ? 'Суди…….”' : '…….”')).join('\n\n');
    const requests = scripted((_, step) => {
      if (step === 1) return { calls: [{ name: 'write_plan', input: plan(20) }] };
      if (step === 3 && recovers) return { text: 'Here is your revised plan.' };
      return { text: garbled };
    });
    const reply = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'plan', messages: [{ role: 'user', text: 'Make all workouts 20 minutes' }] })
      .expect(200);
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[2].messages)).not.toContain('Суди');
    expect(reply.body.text).not.toContain('Суди');
    expect(reply.body.text).toBe(
      recovers ? 'Here is your revised plan.' : 'Here is the proposed plan. You can accept it or ask for a change.'
    );
    expect(reply.body.proposedPlan.accepted).toBe(false);
  });

  test('a long conversation reaches the model', async () => {
    const user = await consentedUser();
    const requests = scripted(() => ({ text: 'I understand.' }));
    const messages = Array.from({ length: 39 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      text: `${index} ${'a'.repeat(1200)}`,
    }));
    await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'plan', messages })
      .expect(200);
    expect(requests[0].messages).toHaveLength(39);
    expect(requests[0].messages.at(-1)).toEqual(messages.at(-1));
  });
});
