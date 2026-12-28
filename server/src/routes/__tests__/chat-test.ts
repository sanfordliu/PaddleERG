import { randomUUID } from 'crypto';
import { workoutTotals } from '@paddleerg/shared';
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

(endpoint ? describe : describe.skip)('Coaching chat with DynamoDB Local', () => {
  const table = `chat-${randomUUID()}`;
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

  test('chat needs sign-in and AI consent', async () => {
    await request(app)
      .post('/api/ai/chat')
      .send({ intent: 'goal', messages: [{ role: 'user', text: 'Help me write a goal' }] })
      .expect(401);
    const user = randomUUID();
    await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'goal', messages: [{ role: 'user', text: 'Help me write a goal' }] })
      .expect(403);
  });

  test('chat can save a goal and propose a library workout that is saved only after Save', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    const goal = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({
        intent: 'goal',
        messages: [
          {
            role: 'user',
            text: 'Finish a 5 km paddle in 8 weeks, three times a week, 45 minutes each',
          },
        ],
      })
      .expect(200);
    expect(goal.body.text).toBeTruthy();
    expect(goal.body.proposedPlan.trainingPlan).toBeTruthy();
    await request(app).post('/api/plan/accept').set('Authorization', auth(user)).expect(200);
    const stored = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
    expect(stored.body.text).toContain('5 km');
    expect(stored.body.text).toBe(goal.body.proposedPlan.goal);

    const workout = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'workout', messages: [{ role: 'user', text: 'Build an easy 45 minute workout' }] })
      .expect(200);
    expect(workout.body.savedWorkoutIds).toEqual([]);
    expect(workout.body.proposedWorkout.name).toBeTruthy();
    expect(workout.body.proposedWorkout.workout.blocks.length).toBeGreaterThan(0);
    const before = await request(app).get('/api/library').set('Authorization', auth(user)).expect(200);
    expect(before.body.workouts).toEqual([]);

    const saved = await request(app).post('/api/ai/workouts/save').set('Authorization', auth(user)).expect(200);
    expect(saved.body.id).toBe(workout.body.proposedWorkout.id);
    const library = await request(app).get('/api/library').set('Authorization', auth(user)).expect(200);
    expect(library.body.workouts.length).toBeGreaterThan(0);
  });

  test('interval workout chat asks for rest, then proposes a card without saving', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    const asked = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({
        intent: 'workout',
        messages: [{ role: 'user', text: 'Intervals: five rounds of two minutes' }],
      })
      .expect(200);
    expect(asked.body.proposedWorkout).toBeNull();
    expect(asked.body.savedWorkoutIds).toEqual([]);
    expect(asked.body.question.prompt).toMatch(/rest/i);
    expect(asked.body.text).not.toMatch(/I saved what I could/);

    const proposed = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({
        intent: 'workout',
        messages: [
          { role: 'user', text: 'Intervals: five rounds of two minutes' },
          { role: 'assistant', text: asked.body.question.prompt },
          { role: 'user', text: '1 minute easy' },
          { role: 'assistant', text: 'How much time do you have?' },
          { role: 'user', text: '30 minutes' },
        ],
      })
      .expect(200);
    expect(proposed.body.savedWorkoutIds).toEqual([]);
    expect(proposed.body.proposedWorkout.workout.blocks[1].repeat).toBe(5);
    expect(workoutTotals(proposed.body.proposedWorkout.workout).seconds).toBe(1800);
    expect(proposed.body.text).not.toMatch(/I saved what I could/);
    const library = await request(app).get('/api/library').set('Authorization', auth(user)).expect(200);
    expect(library.body.workouts).toEqual([]);
  });

  test('chat continues after the model asks for two tools in one step', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    let step = 0;
    setModelClient({
      async complete() {
        return { text: '', inputTokens: 1, outputTokens: 1 };
      },
      async completeChat(chat) {
        step += 1;
        if (step === 1) {
          return {
            text: '',
            toolCalls: [
              { id: 'call-goals', name: 'read_workouts', input: {} },
              { id: 'call-activity', name: 'read_activity', input: {} },
            ],
            inputTokens: 12,
            outputTokens: 8,
          };
        }
        expect(chat.messages.filter((message) => message.role === 'tool')).toHaveLength(2);
        return {
          text: 'What time are you aiming for over 500 m?',
          toolCalls: [],
          inputTokens: 16,
          outputTokens: 10,
        };
      },
    });
    try {
      const reply = await request(app)
        .post('/api/ai/chat')
        .set('Authorization', auth(user))
        .send({
          intent: 'goal',
          messages: [
            { role: 'assistant', text: 'Tell me the goal in your own words. I can help write it and save it.' },
            { role: 'user', text: 'I want to achieve 500m in 2' },
          ],
        })
        .expect(200);
      expect(reply.body.text).toContain('500 m');
    } finally {
      setModelClient(null);
    }
  });

  test('a vague chat message asks a multiple-choice question and does not save', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    const reply = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'workout', messages: [{ role: 'user', text: 'help' }] })
      .expect(200);
    expect(reply.body.savedWorkoutIds).toEqual([]);
    expect(reply.body.question.choices.length).toBeGreaterThan(1);
    expect(reply.body.question.prompt).toMatch(/\?/);
    const library = await request(app).get('/api/library').set('Authorization', auth(user)).expect(200);
    expect(library.body.workouts).toEqual([]);
  });

  test('workout chat does not use the save-only fallback after tool loops', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    setModelClient({
      async complete() {
        return { text: '', inputTokens: 1, outputTokens: 1 };
      },
      async completeChat() {
        return {
          text: '',
          toolCalls: [{ id: 'call-load', name: 'read_activity', input: {} }],
          inputTokens: 8,
          outputTokens: 4,
        };
      },
    });
    try {
      const reply = await request(app)
        .post('/api/ai/chat')
        .set('Authorization', auth(user))
        .send({ intent: 'workout', messages: [{ role: 'user', text: 'An easy 20 minute paddle' }] })
        .expect(200);
      expect(reply.body.text).not.toMatch(/I saved what I could/);
      expect(reply.body.savedWorkoutIds).toEqual([]);
      expect(reply.body.proposedWorkout).toBeNull();
      expect(reply.body.question).toBeNull();
      expect(reply.body.text).toMatch(/could not finish/);
      const library = await request(app).get('/api/library').set('Authorization', auth(user)).expect(200);
      expect(library.body.workouts).toEqual([]);
    } finally {
      setModelClient(null);
    }
  });

  test('workout chat gives the model the previous proposal and actual duration', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    let seconds = 720;
    const systems: string[] = [];
    const results: unknown[] = [];
    setModelClient({
      async complete() {
        return { text: '', inputTokens: 1, outputTokens: 1 };
      },
      async completeChat(chat) {
        const last = chat.messages.at(-1);
        if (last?.role === 'tool') {
          results.push(last.result);
          return { text: 'Here is the workout.', toolCalls: [], inputTokens: 1, outputTokens: 1 };
        }
        systems.push(chat.system);
        return {
          text: '',
          toolCalls: [{
            id: 'workout',
            name: 'write_workouts',
            input: {
              availableMinutes: seconds / 60,
              draft: JSON.stringify({
                blocks: [{ repeat: '1', steps: [{ effort: 'easy', endsBy: 'time', amount: String(seconds) }] }],
                why: 'An easy paddle.',
              }),
            },
          }],
          inputTokens: 1,
          outputTokens: 1,
        };
      },
    });
    try {
      const send = (text: string) =>
        request(app)
          .post('/api/ai/chat')
          .set('Authorization', auth(user))
          .send({ intent: 'workout', messages: [{ role: 'user', text }] })
          .expect(200);
      await send('An easy workout');
      seconds = 1200;
      const revised = await send('20 min');
      expect(systems[1]).toContain('"totalMinutes":12');
      expect(results[1]).toMatchObject({ status: 'proposed', totalMinutes: 20 });
      expect(revised.body.proposedWorkout.workout.blocks[0].steps[0].end.seconds).toBe(1200);
      const saved = await request(app).post('/api/ai/workouts/save').set('Authorization', auth(user)).expect(200);
      expect(saved.body.id).toBe(revised.body.proposedWorkout.id);
    } finally {
      setModelClient(null);
    }
  });
});
