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
import { gzipSync } from 'zlib';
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

    const conversation = [
      { role: 'user', text: '500 m in 2:00' },
      { role: 'assistant', text: asked.body.question.prompt },
      { role: 'user', text: 'About 8 weeks' },
      { role: 'assistant', text: timed.body.question.prompt },
      { role: 'user', text: 'Three times a week' },
    ];
    const availability = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'plan', messages: conversation })
      .expect(200);
    expect(availability.body.proposedPlan).toBeNull();
    expect(availability.body.question.prompt).toMatch(/how much time/i);

    const proposed = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({
        intent: 'plan',
        messages: [
          ...conversation,
          { role: 'assistant', text: availability.body.question.prompt },
          { role: 'user', text: '45 minutes' },
        ],
      })
      .expect(200);
    expect(proposed.body.proposedPlan.sessions.length).toBeGreaterThan(2);
    for (const session of proposed.body.proposedPlan.sessions) {
      expect(workoutTotals(session.workout).seconds).toBe(45 * 60);
    }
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
        messages: [{ role: 'user', text: 'Paddle 500 m in 2:00 in about 8 weeks, three times a week, 20 minutes each' }],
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
    trainingPlan: 'Build an aerobic base, then develop endurance. Retest every four weeks.',
    availableMinutes: minutes,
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
    let pending: { name: string; input: unknown } | null = null;
    let sequence = 0;
    setModelClient({
      async complete() {
        return { text: '', inputTokens: 1, outputTokens: 1 };
      },
      async completeChat(input) {
        const snapshot = JSON.parse(JSON.stringify({ ...input, signal: undefined }));
        let result: ReturnType<typeof handler>;
        const last = input.messages.at(-1);
        let continuing = false;
        if (pending) {
          const next = pending;
          pending = null;
          if (last?.role === 'tool' && (last.result as { error?: string })?.error) {
            // The first step failed; let the scripted model respond to that error.
            requests.push(snapshot);
            result = handler(input, requests.length);
          } else {
            result = { calls: [next] };
            continuing = true;
          }
        } else {
          requests.push(snapshot);
          result = handler(input, requests.length);
        }
        // Split combined test fixtures into the two planning steps.
        const call = !continuing && result.calls?.length === 1 ? result.calls[0] : null;
        if (call?.name === 'write_plan' && result.stopReason !== 'max_tokens') {
          const full = (
            typeof call.input === 'string' ? JSON.parse(call.input) : call.input
          ) as Record<string, unknown>;
          const metadata = {
            goal: full.goal,
            trainingPlan: full.trainingPlan,
            availableMinutes: full.availableMinutes,
            daysPerWeek: full.daysPerWeek,
          };
          const context = JSON.parse(input.system.split('Athlete context:\n')[1]);
          const current = context.draftGoal;
          const same =
            current &&
            current.goal === metadata.goal &&
            current.trainingPlan === metadata.trainingPlan &&
            current.availableMinutes === metadata.availableMinutes &&
            current.daysPerWeek === metadata.daysPerWeek;
          if (!same) {
            const workouts: Record<string, unknown> = { ...full };
            for (const key of Object.keys(metadata)) delete workouts[key];
            pending = { name: 'write_plan', input: workouts };
            result = { ...result, calls: [{ name: 'write_training_goal', input: metadata }] };
          }
        } else if (call?.name === 'write_plan' && result.stopReason === 'max_tokens') {
          if (!input.tools.some((tool) => tool.name === 'write_plan')) {
            result = { ...result, calls: [{ ...call, name: 'write_training_goal' }] };
          }
        }
        sequence += 1;
        return {
          text: result.text ?? '',
          toolCalls: (result.calls ?? []).map((item, index) => ({
            id: `call-${sequence}-${index}`,
            ...item,
          })),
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
      step === 1 ? { calls: [{ name: 'write_plan', input: plan(18) }] } : { text: 'Here are your 18-minute workouts.' }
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
    expect(requests[0].system).toContain('"steps":[{"effort":"easy","minutes":18}]');
    expect(requests[0].system).toContain('"totalMinutes":18');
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
      if (step === 1) return { calls: [{ name: 'write_plan', input: plan(18) }], stopReason: 'max_tokens' };
      if (step === 2) return { calls: [{ name: 'write_plan', input: bad }] };
      if (step === 3) return { calls: [{ name: 'write_plan', input: { ...plan(120), availableMinutes: 60 } }] };
      if (step < 6) return { calls: [{ name: 'read_activity', input: {} }] };
      if (step === 6) return { calls: [{ name: 'write_plan', input: plan(20) }] };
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
    expect(errorAt(3)).toContain('the athlete has 60 minutes');
    expect(requests).toHaveLength(7);
    expect(reply.body.proposedPlan.sessionCount).toBe(6);
    expect(reply.body.proposedPlan.sessions[0].workout.coaching.test).toBe('standard');
    expect(reply.body.proposedPlan.sessions[2].draft).toEqual({ ...draft(20), why: 'Third session.' });
  });

  test.each(['error', 'loop', 'invalid'] as const)('plan chat does not invent a plan after failure (%s)', async (mode) => {
    const user = await consentedUser();
    scripted((_, step) =>
      step === 1 ? { calls: [{ name: 'write_plan', input: plan(18) }] } : { text: 'Initial plan.' }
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
      trainingPlan: 'Build endurance and then practise race-specific intervals.',
      availableMinutes: 20,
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
      expect(workoutTotals(session.workout).seconds).toBe(1200);
      if (index === 1) {
        expect(session.draft.blocks[0].steps[0].effort).toBe('easy');
      } else if (!session.workout.coaching.test) {
        expect(session.draft.why).toBe('');
      }
    }
    expect(requests[0].coachingIntent).toBe('plan');
    expect(requests[0].system).toContain('"profile":');
    expect(requests[0].tools.map((tool) => tool.name)).not.toContain('read_load');
    expect(requests[1].messages.at(-1)).toMatchObject({
      result: {
        status: 'proposed',
        durations: [{ fromSession: 1, toSession: 16, totalMinutes: 20 }],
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
        return { calls: [{ name: 'write_plan', input: { goal: 'Paddle', trainingPlan: 'Build endurance.', availableMinutes: 15, daysPerWeek: 2, workouts: '[{broken' } }] };
      }
      if (step === 2) {
        return {
          calls: [{
            name: 'write_plan',
            input: { goal: 'Paddle', trainingPlan: 'Build endurance.', availableMinutes: 15, daysPerWeek: 2, workouts: [{ steps: [{ effort: 'easy', minutes: 'unknown' }] }] },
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
                trainingPlan: 'Build endurance.',
                availableMinutes: 20,
                daysPerWeek: 2,
                workouts: [
                  { steps: [{ effort: 'easy', minutes: 20 }] },
                  { steps: [{ effort: 'easy', minutes: 20 }] },
                  { steps: [{ effort: 'easy', meters: 500 }] },
                ],
              },
            },
          ],
        };
      }
      if (step === 4) return { calls: [{ name: 'write_plan', input: { ...plan(20), repeat: 1 } }] };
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
    expect(errorAt(3)).toContain('Use minutes for every step');
    expect(errorAt(4)).toContain('"status":"proposed"');
    expect(reply.body.proposedPlan.sessionCount).toBe(3);
    expect(reply.body.proposedPlan.sessions[2].workout.blocks[0].steps[0]).toMatchObject({
      end: { type: 'time', seconds: 1200 },
      target: null,
    });
    expect(JSON.stringify(requests[4].messages)).not.toContain('broken');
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
  test.each(['plan', 'goal'] as const)(
    '%s chat saves a detailed goal and fills different available times',
    async (intent) => {
      const user = await consentedUser();
      const goal =
        'Finish a 5 km kayak paddle with steady technique. Build aerobic endurance and a smooth catch, and measure progress with retests every four weeks.';
      const trainingPlan =
        'Weeks 1–2: build an aerobic base.\nWeeks 3–4: develop endurance with steady paddling.';
      const input = {
        goal,
        trainingPlan,
        availableMinutes: 45,
        daysPerWeek: 3,
        workouts: [
          { sessions: 2, steps: [{ effort: 'steady', minutes: 45 }], why: 'Build endurance.' },
          {
            availableMinutes: 90,
            steps: [{ effort: 'easy', minutes: 90 }],
            why: 'Long easy paddle.',
          },
        ],
        repeat: 4,
      };
      const mismatch = {
        ...input,
        workouts: [{ sessions: 3, steps: [{ effort: 'easy', minutes: 120 }] }],
        repeat: 1,
      };
      const requests = scripted((_, step) => {
        if (step === 1) {
          const { availableMinutes: _available, ...missing } = input;
          return { calls: [{ name: 'write_plan', input: missing }] };
        }
        if (step === 2) return { calls: [{ name: 'write_plan', input: mismatch }] };
        if (step === 3) return { calls: [{ name: 'write_plan', input }] };
        return { text: 'Here is your goal and plan.' };
      });
      const reply = await request(app)
        .post('/api/ai/chat')
        .set('Authorization', auth(user))
        .send({
          intent,
          messages: [
            {
              role: 'user',
              text: 'Finish a 5 km paddle. I have 45 minutes on weekdays and 90 on Saturday.',
            },
          ],
        })
        .expect(200);
      expect(JSON.stringify(requests[1].messages.at(-1))).toContain('ask_question');
      expect(JSON.stringify(requests[2].messages.at(-1))).toContain('the athlete has 45 minutes');
      expect(requests[0].system).toContain('Paddle coaching knowledge');
      const proposed = reply.body.proposedPlan;
      expect(proposed).toMatchObject({ goal, trainingPlan, sessionCount: 12 });
      const check = (value: { sessions: { workout: Parameters<typeof workoutTotals>[0] }[] }) => {
        expect(value.sessions.map((session) => workoutTotals(session.workout).seconds)).toEqual(
          Array.from({ length: 12 }, (_, i) => (i % 3 === 2 ? 90 : 45) * 60)
        );
      };
      check(proposed);
      expect(proposed.sessions[0].workout.coaching.test).toBe('standard');
      expect(proposed.sessions[11].workout.coaching.retest).toBe(true);
      expect(proposed.sessions[1].draft.blocks[0].steps.every((s: { effort: string }) => s.effort === 'easy')).toBe(
        true
      );

      const change = async (action: string) => {
        const result = await request(app)
          .post('/api/plan/baseline')
          .set('Authorization', auth(user))
          .send({ action, proposed: true })
          .expect(200);
        check(result.body.plan);
        return result.body.plan;
      };
      expect((await change('gentle')).sessions[0].workout.coaching.test).toBe('beginner');
      await change('skip');
      await change('retest');

      await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
      const stored = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
      expect(stored.body.plan).toMatchObject({ accepted: true, goal, trainingPlan });
      check(stored.body.plan);
      const savedGoal = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
      expect(savedGoal.body.text).toBe(goal);

      const next = scripted(() => ({ text: 'What would you like to change?' }));
      await request(app)
        .post('/api/ai/chat')
        .set('Authorization', auth(user))
        .send({ intent, messages: [{ role: 'user', text: 'Review my plan' }] })
        .expect(200);
      const context = JSON.parse(next[0].system.split('Athlete context:\n')[1]);
      expect(context.currentPlan.trainingPlan).toBe(trainingPlan);
      expect(context.currentPlan.workouts[0].availableMinutes).toBe(45);
    }
  );

  test('a baseline test shorter than 16 minutes asks for more time', async () => {
    const user = await consentedUser();
    const requests = scripted((_, step) =>
      step === 1
        ? { calls: [{ name: 'write_plan', input: plan(10) }] }
        : { text: 'Can you give the baseline test 16 minutes?' }
    );
    const reply = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'plan', messages: [{ role: 'user', text: 'I have 10 minutes' }] })
      .expect(200);
    expect(reply.body.proposedPlan).toBeNull();
    expect(JSON.stringify(requests[1].messages.at(-1))).toContain('at least 16 minutes');
  });

  test.each([
    ['plan', 'max_tokens'],
    ['goal', 'max_tokens'],
    ['plan', 'timeout'],
  ] as const)(
    '%s chat writes the goal first and retries workouts without reasoning after %s',
    async (intent, failure) => {
      const user = await consentedUser();
      const requests: ModelChatRequest[] = [];
      let aborted = false;
      const originalTimeout = global.setTimeout;
      const timer =
        failure === 'timeout'
          ? jest.spyOn(global, 'setTimeout').mockImplementation(((
              callback: () => void,
              ms?: number,
              ...args: unknown[]
            ) => originalTimeout(callback, ms === 20_000 ? 10 : ms, ...args)) as typeof setTimeout)
          : null;
      setModelClient({
        async complete() {
          return { text: '', inputTokens: 1, outputTokens: 1 };
        },
        async completeChat(input) {
          requests.push(JSON.parse(JSON.stringify({ ...input, signal: undefined })));
          const step = requests.length;
          if (step === 2 && failure === 'timeout') {
            input.signal?.addEventListener('abort', () => {
              aborted = true;
            });
            return new Promise(() => {});
          }
          const calls =
            step === 1
              ? [
                  {
                    id: 'goal',
                    name: 'write_training_goal',
                    input: {
                      goal: 'Finish 500 m in two minutes by building endurance and consistent technique.',
                      trainingPlan:
                        'Build an aerobic base, then practise short intervals for the 500 m goal.',
                      availableMinutes: 20,
                      daysPerWeek: 2,
                    },
                  },
                ]
              : step === 3
                ? [
                    {
                      id: 'workouts',
                      name: 'write_plan',
                      input: {
                        workouts: [
                          {
                            sessions: 8,
                            steps: [
                              { effort: 'easy', minutes: 4 },
                              { effort: 'steady', minutes: 12 },
                              { effort: 'easy', minutes: 4 },
                            ],
                          },
                        ],
                      },
                    },
                  ]
                : [];
          return {
            text: step === 4 ? 'Here is your goal and plan.' : '',
            toolCalls: calls,
            stopReason: step === 2 ? 'max_tokens' : calls.length ? 'tool_use' : 'end_turn',
            inputTokens: 8,
            outputTokens: 4,
          };
        },
      });
      try {
        const reply = await request(app)
          .post('/api/ai/chat')
          .set('Authorization', auth(user))
          .send({
            intent,
            messages: [
              { role: 'user', text: '500 m in 2 minutes. Two times a week, 20 minutes each.' },
            ],
          })
          .expect(200);
        expect(requests).toHaveLength(4);
        expect(requests.map((item) => item.disableReasoning ?? false)).toEqual([
          true,
          true,
          true,
          true,
        ]);
        if (failure === 'timeout') expect(aborted).toBe(true);
        expect(requests[0].tools.map((tool) => tool.name)).toContain('write_training_goal');
        expect(requests[0].tools.map((tool) => tool.name)).not.toContain('write_plan');
        const workoutTool = requests[1].tools.find((tool) => tool.name === 'write_plan');
        expect(Object.keys(workoutTool!.inputSchema.properties as object)).toEqual(['phases']);
        expect(requests[2].system).toContain('"draftGoal"');
        expect(requests[2].system).toContain('Finish 500 m in two minutes');
        expect(requests[2].system).not.toContain('maxSessionMinutes');
        expect(reply.body.proposedPlan).toMatchObject({
          goal: 'Finish 500 m in two minutes by building endurance and consistent technique.',
          trainingPlan: 'Build an aerobic base, then practise short intervals for the 500 m goal.',
          sessionCount: 8,
        });
        expect(reply.body.proposedPlan.sessions[0].workout.coaching.test).toBe('standard');
        for (const session of reply.body.proposedPlan.sessions) {
          expect(workoutTotals(session.workout).seconds).toBe(1200);
        }
      } finally {
        timer?.mockRestore();
      }
    }
  );

  test('phased plans fit approximate durations, preserve grouped intervals, and support revisions', async () => {
    const user = await consentedUser();
    const phases = [
      {
        weeks: 2,
        workouts: [
          {
            steps: [
              { effort: 'easy', minutes: 4 },
              { repeat: 4, steps: [{ effort: 'steady', minutes: 2 }, { effort: 'easy', minutes: 1 }] },
              { effort: 'easy', minutes: 3 },
              { effort: 'easy', minutes: 0 },
            ],
            why: 'Build endurance.',
          },
          {
            steps: [
              { effort: 'easy', minutes: 4 },
              { effort: 'steady', minutes: 14 },
              { effort: 'easy', minutes: 3.5 },
            ],
            why: 'Practise technique.',
          },
        ],
      },
      {
        weeks: 2,
        workouts: [
          { steps: [{ effort: 'easy', minutes: 3 }, { effort: 'steady', minutes: 15 }, { effort: 'easy', minutes: 3 }] },
          { steps: [{ effort: 'easy', minutes: 18 }] },
        ],
      },
    ];
    const requests: ModelChatRequest[] = [];
    let revising = false;
    setModelClient({
      async complete() {
        return { text: '', inputTokens: 1, outputTokens: 1 };
      },
      async completeChat(input) {
        requests.push(JSON.parse(JSON.stringify({ ...input, signal: undefined })));
        const last = input.messages.at(-1)!;
        let calls: { id: string; name: string; input: unknown }[] = [];
        let text = '';
        if (last.role === 'user' && last.text.startsWith('Make')) {
          text = 'I will update your plan. Phase 1 will use longer workouts. '.repeat(12);
        } else if (last.role === 'user' && last.text.startsWith('Your message did not')) {
          calls = [{ id: 'revise', name: 'revise_training_goal', input: { availableMinutes: 30 } }];
        } else if (last.role === 'user') {
          calls = [
            {
              id: 'goal',
              name: 'write_training_goal',
              input: {
                goal: {
                  objective: 'Paddle 500 m in two minutes within four weeks.',
                  fitness: 'Build aerobic endurance.',
                  technique: 'Start with a clean catch and finish each stroke.',
                  progress: 'Compare retests with the baseline.',
                },
                trainingPlan: 'Build a base for two weeks, then develop endurance for two weeks.',
                availableMinutes: 20,
                daysPerWeek: 2,
                weeks: 4,
              },
            },
          ];
        } else if (last.role === 'tool' && (last.name === 'write_training_goal' || last.name === 'revise_training_goal')) {
          const revisedPhases = [
            {
              weeks: 2,
              workouts: [
                {
                  steps: [
                    { effort: 'easy', minutes: 4 },
                    { repeat: 4, steps: [{ effort: 'steady', minutes: 4 }, { effort: 'easy', minutes: 1.75 }] },
                    { effort: 'easy', minutes: 3 },
                  ],
                  why: 'Build endurance.',
                },
                {
                  steps: [
                    { effort: 'easy', minutes: 4 },
                    { effort: 'steady', minutes: 22.5 },
                    { effort: 'easy', minutes: 3.5 },
                  ],
                  why: 'Practise technique.',
                },
              ],
            },
            {
              weeks: 2,
              workouts: [
                { steps: [{ effort: 'easy', minutes: 3 }, { effort: 'steady', minutes: 24 }, { effort: 'easy', minutes: 3 }] },
                { steps: [{ effort: 'easy', minutes: 30 }] },
              ],
            },
          ];
          const submitted = revising
            ? JSON.stringify(revisedPhases).slice(0, -1)
            : JSON.stringify(phases);
          calls = [{ id: 'plan', name: 'write_plan', input: { phases: submitted } }];
        } else {
          text = 'Here is your plan.';
        }
        return {
          text,
          toolCalls: calls,
          stopReason: calls.length ? 'tool_use' : 'end_turn',
          inputTokens: 8,
          outputTokens: 4,
        };
      },
    });
    const send = (text: string) =>
      request(app)
        .post('/api/ai/chat')
        .set('Authorization', auth(user))
        .send({ intent: 'plan', messages: [{ role: 'user', text }] })
        .expect(200);

    const first = await send('500 m in 2 minutes. Two times a week, 20 minutes each.');
    const proposed = first.body.proposedPlan;
    expect(proposed).toMatchObject({ weeks: 4, daysPerWeek: 2, sessionCount: 8 });
    expect(proposed.goal).toBe(
      [
        'Target: Paddle 500 m in two minutes within four weeks.',
        'Fitness: Build aerobic endurance.',
        'Technique and pacing: Start with a clean catch and finish each stroke.',
        'Progress: Compare retests with the baseline.',
      ].join('\n\n')
    );
    expect(proposed.sessions[0].workout.coaching.test).toBe('standard');
    for (const session of proposed.sessions) expect(workoutTotals(session.workout).seconds).toBe(1200);
    // A small correction extends the main set and keeps the warm-up and cool-down.
    expect(proposed.sessions[2].draft.blocks).toEqual([
      { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 240 }] },
      {
        repeat: 4,
        steps: [
          { effort: 'steady', endsBy: 'time', amount: 130 },
          { effort: 'easy', endsBy: 'time', amount: 65 },
        ],
      },
      { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 180 }] },
    ]);

    revising = true;
    requests.length = 0;
    const revised = await send('Make every workout 30 minutes.');
    expect(requests[0].tools.map((tool) => tool.name)).toContain('revise_training_goal');
    expect(revised.body.proposedPlan).toMatchObject({
      goal: proposed.goal,
      trainingPlan: proposed.trainingPlan,
      weeks: 4,
      daysPerWeek: 2,
      sessionCount: 8,
    });
    expect(revised.body.proposedPlan.sessions[0].workout.coaching.test).toBe('standard');
    for (const session of revised.body.proposedPlan.sessions) {
      expect(workoutTotals(session.workout).seconds).toBe(1800);
    }
  });
  test.each([
    [52, 2],
    [52, 7],
    [104, 7],
  ])('a %i-week plan with %i weekly workouts is stored, revised, and accepted', async (weeks, daysPerWeek) => {
    const user = await consentedUser();
    const requests: ModelChatRequest[] = [];
    const workout = (minutes: number, why: string) => ({
      steps: [
        { effort: 'easy', minutes: 5 },
        { effort: 'steady', minutes: minutes - 10 },
        { effort: 'easy', minutes: 5 },
      ],
      why,
    });
    const makePhases = (length: number, minutes: number) => {
      const first = Math.floor(length / 2);
      return [first, length - first].map((count, phase) => ({
        weeks: count,
        workouts: Array.from({ length: daysPerWeek }, (_, day) =>
          workout(minutes, `Phase ${phase + 1}, session ${day + 1}: build aerobic endurance.`)
        ),
      }));
    };
    setModelClient({
      async complete() {
        return { text: '', inputTokens: 1, outputTokens: 1 };
      },
      async completeChat(input) {
        requests.push(JSON.parse(JSON.stringify({ ...input, signal: undefined })));
        const last = input.messages.at(-1)!;
        let calls: { id: string; name: string; input: unknown }[] = [];
        if (last.role === 'user' && last.text.startsWith('Change')) {
          calls = [{ id: 'revise', name: 'revise_training_goal', input: { availableMinutes: 40 } }];
        } else if (last.role === 'user') {
          calls = [
            {
              id: 'goal',
              name: 'write_training_goal',
              input: {
                goal: 'Build paddling endurance over the requested period.',
                trainingPlan: 'Build an aerobic base, then develop endurance.',
                availableMinutes: 30,
                daysPerWeek,
                weeks,
              },
            },
          ];
        } else if (
          last.role === 'tool' &&
          (last.name === 'write_training_goal' || last.name === 'revise_training_goal')
        ) {
          const minutes = last.name === 'revise_training_goal' ? 40 : 30;
          // The first submission is too short and must be corrected by the coach.
          calls = [{ id: `plan-${requests.length}`, name: 'write_plan', input: { phases: makePhases(weeks - 1, minutes) } }];
        } else if (last.role === 'tool' && last.name === 'write_plan' && (last.result as { error?: string }).error) {
          const context = JSON.parse(input.system.split('Athlete context:\n')[1]);
          calls = [
            {
              id: `plan-${requests.length}`,
              name: 'write_plan',
              input: { phases: makePhases(weeks, context.draftGoal.availableMinutes) },
            },
          ];
        }
        return {
          text: calls.length ? '' : 'Here is your plan.',
          toolCalls: calls,
          inputTokens: 8,
          outputTokens: 4,
        };
      },
    });
    const send = (text: string) =>
      request(app)
        .post('/api/ai/chat')
        .set('Authorization', auth(user))
        .send({ intent: 'plan', messages: [{ role: 'user', text }] })
        .expect(200);

    const started = Date.now();
    const first = await send('Make a long-term plan.');
    const proposed = first.body.proposedPlan;
    expect(proposed).toMatchObject({ weeks, daysPerWeek, sessionCount: weeks * daysPerWeek });
    expect(proposed.sessions[0].workout.coaching.test).toBe('standard');
    expect(proposed.sessions.every((session: { workout: Parameters<typeof workoutTotals>[0] }) =>
      workoutTotals(session.workout).seconds === 1800
    )).toBe(true);
    expect(Date.now() - started).toBeLessThan(30_000);

    const accepted = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    expect(accepted.body.plan).toMatchObject({ accepted: true, weeks, sessionCount: weeks * daysPerWeek });

    requests.length = 0;
    const revised = await send('Change every workout to 40 minutes.');
    const context = JSON.parse(requests[0].system.split('Athlete context:\n')[1]);
    expect(context.currentPlan.phases).toHaveLength(2);
    expect(context.currentPlan.phases.reduce((sum: number, phase: { weeks: number }) => sum + phase.weeks, 0)).toBe(weeks);
    expect(revised.body.proposedPlan).toMatchObject({ weeks, daysPerWeek, sessionCount: weeks * daysPerWeek });
    const stored = (await getAccountStore().getJsonDocument(user, GOAL_PLAN_KEY))!;
    expect(gzipSync(JSON.stringify(stored.data)).length).toBeLessThan(400 * 1024);
    const final = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    expect(final.body.plan.sessions).toHaveLength(weeks * daysPerWeek);
    expect(workoutTotals(final.body.plan.sessions[weeks * daysPerWeek - 1].workout).seconds).toBe(2400);
  }, 60_000);

});
