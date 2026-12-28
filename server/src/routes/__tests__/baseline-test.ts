import { randomUUID } from 'crypto';
import { BASELINE_STEPS, type StructuredWorkout } from '@paddleerg/shared';
import { workout as uploadFixture } from '../../account/__tests__/fixtures';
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
import { writeProposedPlan } from '../../ai/plan';
import { loadWorkoutBuildContext } from '../../ai/workoutContext';

const prev = { ...process.env };
const endpoint = process.env.DATA_TEST_ENDPOINT;

(endpoint ? describe : describe.skip)('Baseline tests with DynamoDB Local', () => {
  const table = `baseline-${randomUUID()}`;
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

  const draft = (effort = 'steady', minutes = 16) => ({
    blocks: [
      {
        repeat: 1,
        steps: [{ effort, endsBy: 'time', amount: minutes * 60 }],
      },
    ],
    why: 'Training.',
  });

  async function athlete(beginner = false) {
    const user = randomUUID();
    const send = (method: 'get' | 'put' | 'post' | 'delete', path: string, body?: object) => {
      const req = request(app)[method](`/api${path}`).set('Authorization', auth(user));
      return body ? req.send(body) : req;
    };
    await send('put', '/settings', { stravaSportType: 'Kayaking' }).expect(200);
    if (beginner)
      await send('put', '/profile', {
        profile: { fitnessLevel: 'beginner' },
      }).expect(200);
    const propose = () =>
      writeProposedPlan(user, {
        goal: 'Build endurance',
        weeks: 4,
        daysPerWeek: 3,
        sessions: Array.from({ length: 12 }, () => ({ draft: draft() })),
      });
    return { user, send, propose };
  }

  type Athlete = Awaited<ReturnType<typeof athlete>>;

  async function upload(
    a: Athlete,
    structured: StructuredWorkout,
    startedAt: number,
    speedFactor = 1
  ) {
    const id = randomUUID();
    const protocol = structured.coaching!.test!;
    const count = 960;
    const data = uploadFixture(count, startedAt);
    const steps = BASELINE_STEPS[protocol];
    const t: number[] = [];
    const elapsedSeconds: number[] = [];
    const distanceMeters: number[] = [];
    const strokeRateSpm: number[] = [];
    const instantaneousPowerWatts: number[] = [];
    let distance = 0;
    let index = 0;
    let boundary = steps[0].seconds;
    for (let i = 0; i < count; i++) {
      while (index < steps.length - 1 && i >= boundary) {
        index++;
        boundary += steps[index].seconds;
      }
      const test = protocol === 'standard' && index === 3;
      t.push(startedAt + i * 1000);
      elapsedSeconds.push(i);
      distanceMeters.push(distance);
      strokeRateSpm.push(steps[index].rest ? 0 : test ? 80 : 56);
      instantaneousPowerWatts.push(steps[index].rest ? 0 : test ? 160 : 40);
      distance += steps[index].rest ? 0 : (test ? 1000 / 240 : 2.5) * speedFactor;
    }
    const payload = {
      ...data,
      calculated: { version: 2, coached: true },
      detail: {
        pauses: [],
        structured: {
          workout: structured,
          steps: steps.map((step, i) => ({
            index: i,
            blockIndex: 0,
            stepIndex: i,
            round: 1,
            kind: step.rest ? 'rest' : 'paddle',
            outcome: 'completed',
            seconds: step.seconds,
            meters: 0,
            strokes: 0,
            averagePaceSecondsPer500m: null,
            averageHeartRateBpm: null,
            maxHeartRateBpm: null,
          })),
        },
        bands: null,
      },
    };
    const start = await a.send('put', `/workouts/${id}`, payload);
    if (start.status >= 300) throw new Error(JSON.stringify(start.body));
    const { uploadId, missingChunks } = start.body;
    for (const chunk of missingChunks as number[]) {
      const from = chunk * 600;
      const to = Math.min(count, from + 600);
      await a
        .send('put', `/workouts/${id}/samples/${chunk}`, {
          uploadId,
          samples: {
            t: t.slice(from, to),
            elapsedSeconds: elapsedSeconds.slice(from, to),
            distanceMeters: distanceMeters.slice(from, to),
            strokeRateSpm: strokeRateSpm.slice(from, to),
            instantaneousPowerWatts: instantaneousPowerWatts.slice(from, to),
          },
        })
        .expect(200);
    }
    await a.send('post', `/workouts/${id}/complete`, { uploadId }).expect(200);
    return id;
  }

  test('starts with a test, confirms targets, preserves completed sessions and supports undo', async () => {
    const a = await athlete();
    const proposed = await a.propose();
    expect(proposed.sport).toBe('Kayaking');
    expect(proposed.sessions[0].workout.coaching?.test).toBe('standard');
    expect(proposed.sessions[1].draft.blocks[0].steps[0].effort).toBe('easy');
    expect(proposed.sessions[2].workout.coaching?.targets).toBeUndefined();
    expect(proposed.sessions[10].draft.blocks[0].steps[0].effort).toBe('easy');
    expect(proposed.sessions[11].workout.coaching).toMatchObject({
      test: 'standard',
      retest: true,
    });

    await a.send('post', '/plan/accept').expect(200);
    const id = await upload(a, proposed.sessions[0].workout, Date.now() - 3600_000);
    await a.send('post', '/plan/advance', { sessionId: proposed.sessions[0].id }).expect(200);

    const pending = (await a.send('get', '/baseline').expect(200)).body;
    expect(pending.pending).toHaveLength(1);
    expect(pending.pending[0]).toMatchObject({ workoutId: id, valid: true });
    expect(pending.baselines.Kayaking).toBeUndefined();

    const confirmed = await a
      .send('post', '/baseline', {
        action: 'confirm',
        workoutId: id,
        feedback: { bestEffort: true, conversational: true },
      })
      .expect(200);
    expect(confirmed.body.baselines.Kayaking.workoutId).toBe(id);
    expect(confirmed.body.pending).toEqual([]);

    // Changing the selected sport does not change the plan's sport.
    const settings = (await a.send('get', '/settings').expect(200)).body;
    await a
      .send('put', '/settings', {
        stravaSportType: 'Rowing',
        version: settings.version,
      })
      .expect(200);
    const plan = (await a.send('get', '/plan').expect(200)).body.plan;
    expect(plan.sport).toBe('Kayaking');
    expect(plan.sessions[0].workout).toEqual(proposed.sessions[0].workout);
    expect(plan.sessions[1].workout.coaching.targets.easy.power).toEqual({
      lo: 52,
      hi: 73,
    });

    const context = await loadWorkoutBuildContext(a.user);
    expect(context.load.history.some((h) => h.hard)).toBe(true);

    const current = (await a.send('get', '/settings').expect(200)).body;
    await a
      .send('put', '/settings', {
        stravaSportType: 'Kayaking',
        version: current.version,
      })
      .expect(200);
    const reused = await a.propose();
    expect(reused.baseline?.workoutId).toBe(id);
    expect(reused.sessions[0].workout.coaching?.test).toBeUndefined();

    await a.send('post', '/baseline', { action: 'undo', sport: 'Kayaking' }).expect(200);
    const undone = (await a.send('get', '/plan').expect(200)).body.plan;
    expect(undone.baseline).toBeNull();
    expect(undone.sessions[0].workout).toEqual(proposed.sessions[0].workout);
  });

  test('uses a gentle test for beginners and allows switching or skipping', async () => {
    const a = await athlete(true);
    const proposed = await a.propose();
    expect(proposed.sessions[0].workout.coaching?.test).toBe('beginner');
    await a.send('post', '/plan/baseline', { action: 'standard', proposed: true }).expect(400);
    const skipped = await a
      .send('post', '/plan/baseline', { action: 'skip', proposed: true })
      .expect(200);
    expect(skipped.body.plan.skippedBaseline).toBe(true);
    expect(skipped.body.plan.sessions[0].workout.coaching.test).toBeUndefined();
    expect(skipped.body.plan.sessions[0].workout.blocks[0].steps[0].target).toBeNull();

    const restored = await a
      .send('post', '/plan/baseline', { action: 'retest', proposed: true })
      .expect(200);
    expect(restored.body.plan.sessions[0].workout.coaching.test).toBe('beginner');
    await a.send('post', '/plan/accept').expect(200);
    const id = await upload(a, restored.body.plan.sessions[0].workout, Date.now() - 3600_000);
    await a
      .send('post', '/baseline', {
        action: 'confirm',
        workoutId: id,
        feedback: { conversationalStage: 0 },
      })
      .expect(200);
    const plan = (await a.send('get', '/plan').expect(200)).body.plan;
    expect(plan.baseline.protocol).toBe('beginner');
    expect(plan.sessions[2].workout.coaching.targets.threshold).toBeUndefined();

    await a.send('delete', `/workouts/${id}`).expect(204);
    expect((await a.send('get', '/baseline').expect(200)).body.baselines.Kayaking).toBeUndefined();
  });

  test('applies a small retest change and asks before a large one', async () => {
    const a = await athlete();
    const proposed = await a.propose();
    await a.send('post', '/plan/accept').expect(200);
    const testWorkout = proposed.sessions[0].workout;
    const day = 86_400_000;
    const first = await upload(a, testWorkout, Date.now() - 10 * day);
    await a.send('post', '/baseline', { action: 'confirm', workoutId: first }).expect(200);

    const small = await upload(a, testWorkout, Date.now() - 6 * day, 1.02);
    let view = (await a.send('get', '/baseline').expect(200)).body;
    expect(view.baselines.Kayaking.workoutId).toBe(small);
    expect(view.pending).toEqual([]);

    const large = await upload(a, testWorkout, Date.now() - 2 * day, 0.9);
    view = (await a.send('get', '/baseline').expect(200)).body;
    expect(view.baselines.Kayaking.workoutId).toBe(small);
    expect(view.pending[0].workoutId).toBe(large);
  });
});
