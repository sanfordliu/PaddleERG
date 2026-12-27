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

  test('chat can save a goal and a library workout through the MCP tools', async () => {
    const user = randomUUID();
    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    const goal = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'goal', messages: [{ role: 'user', text: 'Save this goal: finish a 5 km paddle' }] })
      .expect(200);
    expect(goal.body.text).toBeTruthy();
    const stored = await request(app).get('/api/goals').set('Authorization', auth(user)).expect(200);
    expect(stored.body.text).toContain('5 km');

    const workout = await request(app)
      .post('/api/ai/chat')
      .set('Authorization', auth(user))
      .send({ intent: 'workout', messages: [{ role: 'user', text: 'Build an easy workout' }] })
      .expect(200);
    expect(workout.body.savedWorkoutIds.length).toBeGreaterThan(0);
    const library = await request(app).get('/api/library').set('Authorization', auth(user)).expect(200);
    expect(library.body.workouts.length).toBeGreaterThan(0);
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
              { id: 'call-goals', name: 'read_goals', input: {} },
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
});
