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
import { setModelClient } from '../../ai/model';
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

  test('an incomplete plan goal asks even when the model only reads, and does not save', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    let steps = 0;
    setModelClient({
      async complete() {
        return { text: '', inputTokens: 1, outputTokens: 1 };
      },
      async completeChat() {
        steps += 1;
        return {
          text: '',
          toolCalls: [{ id: `call-read-${steps}`, name: 'read_load', input: {} }],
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
          intent: 'plan',
          messages: [
            {
              role: 'assistant',
              text: 'Tell me the goal in your own words. I can ask a few questions, then propose a plan of workouts.',
            },
            { role: 'user', text: 'I want to paddle 500 meters in 2 minutes.' },
          ],
        })
        .expect(200);
      expect(reply.body.text).not.toMatch(/I saved what I could/);
      expect(reply.body.savedWorkoutIds).toEqual([]);
      expect(reply.body.proposedPlan).toBeNull();
      expect(reply.body.proposedWorkout).toBeNull();
      expect(reply.body.question.prompt).toMatch(/How long/);
      expect(reply.body.question.choices.length).toBeGreaterThan(1);
      const goals = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
      expect(goals.body.text).toBeFalsy();
      const plan = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
      expect(plan.body.plan).toBeNull();
      const library = await request(app).get('/api/library').set('Authorization', auth(user)).expect(200);
      expect(library.body.workouts).toEqual([]);
    } finally {
      setModelClient(null);
    }
  });

  test('a complete plan goal that writes a plan returns the proposal instead of the save fallback', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    let steps = 0;
    setModelClient({
      async complete() {
        return { text: '', inputTokens: 1, outputTokens: 1 };
      },
      async completeChat() {
        steps += 1;
        if (steps === 1) {
          return {
            text: '',
            toolCalls: [
              {
                id: 'call-plan',
                name: 'write_plan',
                input: {
                  goal: 'Paddle 500 m in 2:00',
                  weeks: 8,
                  daysPerWeek: 3,
                  sessions: [
                    {
                      draft: {
                        blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 1200 }] }],
                        why: 'Easy start.',
                      },
                    },
                    {
                      draft: {
                        blocks: [{ repeat: 1, steps: [{ effort: 'steady', endsBy: 'time', amount: 1200 }] }],
                        why: 'Steady session.',
                      },
                    },
                    {
                      draft: {
                        blocks: [
                          {
                            repeat: 4,
                            steps: [
                              { effort: 'threshold', endsBy: 'time', amount: 60 },
                              { effort: 'rest', endsBy: 'time', amount: 60 },
                            ],
                          },
                        ],
                        why: 'Toward the goal.',
                      },
                    },
                  ],
                },
              },
            ],
            inputTokens: 8,
            outputTokens: 4,
          };
        }
        return {
          text: '',
          toolCalls: [{ id: `call-read-${steps}`, name: 'read_load', input: {} }],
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
          intent: 'plan',
          messages: [{ role: 'user', text: 'Paddle 500 m in 2:00 in about 8 weeks, three times a week' }],
        })
        .expect(200);
      expect(reply.body.text).not.toMatch(/I saved what I could/);
      expect(reply.body.question).toBeNull();
      expect(reply.body.proposedPlan.accepted).toBe(false);
      expect(reply.body.proposedPlan.sessions.length).toBe(24);
      expect(reply.body.proposedPlan.sessions[0].draft.why).toBe('Easy start.');
      expect(reply.body.proposedPlan.sessions[2].draft.why).toBe('Toward the goal.');
      expect(steps).toBe(1);
      const stored = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
      expect(stored.body.plan).toBeNull();
    } finally {
      setModelClient(null);
    }
  });

  test('plan chat tool loops do not use the save-only fallback', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    setModelClient({
      async complete() {
        return { text: '', inputTokens: 1, outputTokens: 1 };
      },
      async completeChat() {
        return {
          text: '',
          toolCalls: [{ id: 'call-load', name: 'read_load', input: {} }],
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
          intent: 'plan',
          messages: [{ role: 'user', text: 'Paddle 500 m in 2:00 in about 8 weeks, three times a week' }],
        })
        .expect(200);
      expect(reply.body.text).not.toMatch(/I saved what I could/);
      expect(reply.body.proposedPlan.accepted).toBe(false);
      expect(reply.body.proposedPlan.sessions.length).toBe(24);
      expect(reply.body.savedWorkoutIds).toEqual([]);
      const library = await request(app).get('/api/library').set('Authorization', auth(user)).expect(200);
      expect(library.body.workouts).toEqual([]);
    } finally {
      setModelClient(null);
    }
  });

  test.each(['model', 'json', 'loop', 'error', 'invalid', 'legacy'] as const)(
    '500 m in 2 mins, no set date, two times a week proposes a relevant plan (%s)',
    async (mode) => {
      const user = randomUUID();
      await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
      const messages: { role: 'user' | 'assistant'; text: string }[] = [
        { role: 'assistant', text: 'Tell me the goal in your own words. I can ask a few questions, then propose a plan of workouts.' },
      ];
      const send = async (text: string) => {
        messages.push({ role: 'user', text });
        const reply = await request(app)
          .post('/api/ai/chat')
          .set('Authorization', auth(user))
          .send({ intent: 'plan', messages })
          .expect(200);
        messages.push({
          role: 'assistant',
          text: mode === 'legacy' && reply.body.question ? 'Choose the answer that fits?' : reply.body.text,
        });
        return reply.body;
      };
      const sessions = [
        {
          blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 600 }] }],
          why: 'An easy start for the 500 m goal.',
        },
        {
          blocks: [
            {
              repeat: 4,
              steps: [
                { effort: 'steady', endsBy: 'distance', amount: 250 },
                { effort: 'rest', endsBy: 'time', amount: 60 },
              ],
            },
          ],
          why: 'Repeated 250 m efforts practice speed for 500 m.',
        },
      ];
      let calls = 0;
      setModelClient({
        async complete() {
          return { text: '', inputTokens: 1, outputTokens: 1 };
        },
        async completeChat(input) {
          calls += 1;
          expect(input.tools.map((tool) => tool.name)).toEqual(['write_plan']);
          if (mode === 'error') throw new Error('Model unavailable');
          if (mode === 'loop' || mode === 'legacy') {
            return {
              text: '',
              toolCalls: [{ id: `read-${calls}`, name: 'read_load', input: {} }],
              inputTokens: 8,
              outputTokens: 4,
            };
          }
          if (mode === 'json') {
            return {
              text: '```json\n' + JSON.stringify({ sessions }) + '\n```',
              toolCalls: [],
              inputTokens: 8,
              outputTokens: 4,
            };
          }
          return {
            text: '',
            toolCalls: [
              {
                id: `plan-${calls}`,
                name: 'write_plan',
                input: {
                  sessions:
                    mode === 'invalid'
                      ? [{ draft: { blocks: [], why: '' } }]
                      : sessions.map((draft) => ({ draft })),
                },
              },
            ],
            inputTokens: 8,
            outputTokens: 4,
          };
        },
      });
      try {
        const first = await send('500 m in 2 mins');
        expect(first.text).toBe('How long do you have to reach this goal?');
        expect(first.question.choices).toContain('No set date');
        const second = await send('No set date');
        expect(second.text).toBe('How many days a week can you train?');
        expect(second.question.choices).toContain('Two times a week');
        expect(calls).toBe(0);

        const result = await send('Two times a week');
        expect(result.question).toBeNull();
        expect(result.text).not.toMatch(/could not propose|I saved what I could|unavailable/i);
        const plan = result.proposedPlan;
        expect(plan).toMatchObject({
          accepted: false,
          goal: '500 m in 2 mins',
          weeks: null,
          daysPerWeek: 2,
          sessionCount: 16,
        });
        expect(plan.milestones).toHaveLength(3);
        expect(plan.milestones[2].session).toBe(16);
        const blocks = plan.sessions.flatMap(
          (session: { draft: { blocks: { repeat: number; steps: { effort: string; endsBy: string; amount: number }[] }[] } }) =>
            session.draft.blocks
        ) as { repeat: number; steps: { effort: string; endsBy: string; amount: number }[] }[];
        expect(
          blocks.some(
            (block) =>
              block.repeat >= 2 &&
              block.steps.some((step) => step.effort !== 'easy' && step.effort !== 'rest' && step.amount <= 180)
          )
        ).toBe(true);
        expect(blocks.every((block) => block.steps.every((step) => step.endsBy === 'time'))).toBe(true);
        if (mode === 'model' || mode === 'json') {
          expect(calls).toBe(1);
          expect(plan.sessions[1].draft.why).toBe(sessions[1].why);
        } else {
          expect(plan.sessions[1].draft.why).toContain('500 m in 2 mins');
          expect(calls).toBe(mode === 'error' ? 1 : 2);
        }
        expect(result.savedWorkoutIds).toEqual([]);
        const before = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
        expect(before.body.plan).toBeNull();
        const library = await request(app).get('/api/library').set('Authorization', auth(user)).expect(200);
        expect(library.body.workouts).toEqual([]);

        const changed = await send('Please make the workouts shorter.');
        expect(changed.proposedPlan.accepted).toBe(false);
        expect(changed.proposedPlan.goal).toBe('500 m in 2 mins');
        expect(changed.proposedPlan.daysPerWeek).toBe(2);

        const accepted = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
        expect(accepted.body.plan.accepted).toBe(true);
        expect(accepted.body.plan.sessions[0].id).toBe(changed.proposedPlan.sessions[0].id);

        // A new proposal keeps the accepted plan active until the athlete accepts the replacement.
        messages.length = 0;
        await send('500 m in 2 mins');
        await send('No set date');
        const replacement = await send('Two times a week');
        const stillActive = await request(app).get('/api/plan').set('Authorization', auth(user)).expect(200);
        expect(stillActive.body.plan.sessions[0].id).toBe(accepted.body.plan.sessions[0].id);
        const replaced = await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
        expect(replaced.body.plan.sessions[0].id).toBe(replacement.proposedPlan.sessions[0].id);
        expect(replaced.body.plan.accepted).toBe(true);
      } finally {
        setModelClient(null);
      }
    }
  );

  test('fallback plans differ for endurance and regular training goals', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    setModelClient({
      async complete() {
        throw new Error('Model unavailable');
      },
      async completeChat() {
        throw new Error('Model unavailable');
      },
    });
    try {
      const propose = async (goal: string) =>
        (
          await request(app)
            .post('/api/ai/chat')
            .set('Authorization', auth(user))
            .send({
              intent: 'plan',
              messages: [
                { role: 'user', text: goal },
                { role: 'assistant', text: 'How long do you have to reach this goal?' },
                { role: 'user', text: 'About 4 weeks' },
                { role: 'assistant', text: 'How many days a week can you train?' },
                { role: 'user', text: '3' },
              ],
            })
            .expect(200)
        ).body.proposedPlan;
      const endurance = await propose('Finish a 5 km paddle');
      expect(endurance.sessionCount).toBe(12);
      expect(endurance.sessions[0].draft.why).toMatch(/Continuous paddling/);
      const habit = await propose('Build a steady paddling habit');
      expect(habit.sessionCount).toBe(12);
      expect(habit.sessions[0].draft.why).toMatch(/manageable session/);
    } finally {
      setModelClient(null);
    }
  });
});
