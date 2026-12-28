import { randomUUID } from 'crypto';
import type { Express } from 'express';
import request from 'supertest';
import {
  configureCognito,
  createLocalTable,
  token,
  trustTestKeys,
} from '../../account/__tests__/fixtures';
import { getAccountStore, MCP_PREFS_KEY, resetAccountStoreCache } from '../../account/store';
import { createApp } from '../../app';

const prev = { ...process.env };
const endpoint = process.env.DATA_TEST_ENDPOINT;

(endpoint ? describe : describe.skip)('MCP routes with DynamoDB Local', () => {
  const table = `mcp-${randomUUID()}`;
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

  test('MCP settings need a signed-in user, and /mcp needs a token', async () => {
    await request(app).get('/api/mcp').expect(401);
    await request(app).post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).expect(401);
  });

  test('a created token can list tools, read a profile without PII, and stops after revoke', async () => {
    const user = randomUUID();
    await request(app)
      .put('/api/profile')
      .set('Authorization', auth(user))
      .send({
        profile: {
          birthYear: 1988,
          gender: 'female',
          fitnessLevel: 'intermediate',
          restingHeartRateBpm: 58,
        },
      })
      .expect(200);
    await request(app)
      .put('/api/goals')
      .set('Authorization', auth(user))
      .send({ text: 'Build a steady 10 km base.' })
      .expect(200);

    const created = await request(app).post('/api/mcp/token').set('Authorization', auth(user)).expect(200);
    expect(created.body.token).toMatch(/^pemcp_/);
    const mcpAuth = `Bearer ${created.body.token}`;

    const listed = await request(app)
      .post('/mcp')
      .set('Authorization', mcpAuth)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      .expect(200);
    expect(listed.body.result.tools.map((tool: { name: string }) => tool.name)).toContain('read_athlete_profile');

    const profile = await request(app)
      .post('/mcp')
      .set('Authorization', mcpAuth)
      .send({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'read_athlete_profile', arguments: {} },
      })
      .expect(200);
    const body = profile.body.result.structuredContent;
    expect(body.ageRange).toBe('30-39');
    expect(body.gender).toBe('female');
    expect(JSON.stringify(body)).not.toMatch(/birthYear|email|1988|strava/i);

    const goals = await request(app)
      .post('/mcp')
      .set('Authorization', mcpAuth)
      .send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read_goals', arguments: {} } })
      .expect(200);
    expect(goals.body.result.structuredContent.text).toBe('Build a steady 10 km base.');

    await request(app).delete('/api/mcp/token').set('Authorization', auth(user)).expect(200);
    await request(app)
      .post('/mcp')
      .set('Authorization', mcpAuth)
      .send({ jsonrpc: '2.0', id: 4, method: 'ping' })
      .expect(401);
  });

  test('another user cannot use a token, and a saved AI draft becomes a library workout', async () => {
    const user = randomUUID();
    const created = await request(app).post('/api/mcp/token').set('Authorization', auth(user)).expect(200);
    const mcpAuth = `Bearer ${created.body.token}`;
    const saved = await request(app)
      .post('/mcp')
      .set('Authorization', mcpAuth)
      .send({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'write_workouts',
          arguments: {
            draft: {
              blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 1200 }] }],
              why: 'Easy aerobic work.',
            },
          },
        },
      })
      .expect(200);
    const id = saved.body.result.structuredContent.id;
    expect(saved.body.result.structuredContent.workout.name).toBeTruthy();

    const library = await request(app).get('/api/library').set('Authorization', auth(user)).expect(200);
    expect(library.body.workouts.some((entry: { id: string }) => entry.id === id)).toBe(true);

    const other = randomUUID();
    const otherToken = await request(app).post('/api/mcp/token').set('Authorization', auth(other)).expect(200);
    const otherWorkouts = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${otherToken.body.token}`)
      .send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'read_workouts', arguments: {} } })
      .expect(200);
    expect(otherWorkouts.body.result.structuredContent.saved).toEqual([]);
  });

  test('the owner can reveal an encrypted token later, and older tokens keep working', async () => {
    const user = randomUUID();
    const other = randomUUID();
    await request(app).post('/api/mcp/token/reveal').expect(401);
    await request(app).post('/api/mcp/token/reveal').set('Authorization', auth(user)).expect(404);

    const created = await request(app).post('/api/mcp/token').set('Authorization', auth(user)).expect(200);
    const secret = created.body.token as string;
    const store = getAccountStore();
    const doc = await store.getJsonDocument(user, MCP_PREFS_KEY);
    expect(JSON.stringify(doc?.data)).not.toContain(secret);

    const settings = await request(app).get('/api/mcp').set('Authorization', auth(user)).expect(200);
    expect(settings.body).toMatchObject({ hasToken: true, canRevealToken: true });
    expect(settings.body.token).toBeUndefined();

    const revealed = await request(app)
      .post('/api/mcp/token/reveal')
      .set('Authorization', auth(user))
      .expect(200);
    expect(revealed.body.token).toBe(secret);
    expect(revealed.headers['cache-control']).toBe('no-store');
    await request(app).post('/api/mcp/token/reveal').set('Authorization', auth(other)).expect(404);

    await request(app).put('/api/mcp').set('Authorization', auth(user)).send({ enabled: false }).expect(200);
    expect(
      (await request(app).post('/api/mcp/token/reveal').set('Authorization', auth(user)).expect(200)).body.token
    ).toBe(secret);
    await request(app).put('/api/mcp').set('Authorization', auth(user)).send({ enabled: true }).expect(200);

    // Simulate a token saved before encrypted copies were stored.
    const current = (await store.getJsonDocument(user, MCP_PREFS_KEY))!;
    const { encryptedToken: _encrypted, ...legacy } = current.data as Record<string, unknown>;
    await store.putJsonDocument(user, MCP_PREFS_KEY, legacy, current.version);
    expect(
      (await request(app).get('/api/mcp').set('Authorization', auth(user)).expect(200)).body
    ).toMatchObject({ hasToken: true, canRevealToken: false });
    await request(app).post('/api/mcp/token/reveal').set('Authorization', auth(user)).expect(409);

    await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${secret}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'ping' })
      .expect(200);
    expect(
      (await request(app).post('/api/mcp/token/reveal').set('Authorization', auth(user)).expect(200)).body.token
    ).toBe(secret);

    const replacement = await request(app).post('/api/mcp/token').set('Authorization', auth(user)).expect(200);
    expect(
      (await request(app).post('/api/mcp/token/reveal').set('Authorization', auth(user)).expect(200)).body.token
    ).toBe(replacement.body.token);

    await request(app).delete('/api/mcp/token').set('Authorization', auth(user)).expect(200);
    await request(app).post('/api/mcp/token/reveal').set('Authorization', auth(user)).expect(404);
    expect(
      ((await store.getJsonDocument(user, MCP_PREFS_KEY))!.data as Record<string, unknown>).encryptedToken
    ).toBeUndefined();
  });
});
