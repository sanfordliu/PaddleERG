import { randomUUID } from 'crypto';
import type { Express } from 'express';
import request from 'supertest';
import {
  configureCognito,
  createLocalTable,
  samples,
  START,
  token,
  trustTestKeys,
  workout,
} from '../../account/__tests__/fixtures';
import { getAccountStore, PROPOSED_WORKOUT_KEY, resetAccountStoreCache } from '../../account/store';
import { convertPlanSessions } from '../plan';
import {
  proposeWorkout,
  readProposedWorkoutForCoach,
  saveProposedWorkout,
} from '../proposedWorkout';
import { loadWorkoutBuildContext } from '../workoutContext';
import { createApp } from '../../app';
import { setModelClient } from '../model';

const prev = { ...process.env };
const endpoint = process.env.DATA_TEST_ENDPOINT;

(endpoint ? describe : describe.skip)('workout context and plan conversion', () => {
  const table = `context-${randomUUID()}`;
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
    setModelClient(null);
    resetAccountStoreCache();
  });

  async function saveWorkout(
    user: string,
    id: string,
    over: Record<string, unknown> = {},
    startedAt = START
  ) {
    const body = {
      ...workout(700, startedAt),
      effortRating: 8,
      calculated: {
        version: 2,
        effort: {
          even: true,
          activeSeconds: 700,
          sustainedHr: 160,
          bestSpeed: { 60: 4, 180: 0, 300: 3.2 },
        },
      },
      ...over,
    };
    const send = (method: 'put' | 'post', path: string, payload: object) =>
      request(app)[method](`/api${path}`).set('Authorization', auth(user)).send(payload);
    const start = await send('put', `/workouts/${id}`, body).expect(200);
    const { uploadId, missingChunks } = start.body as { uploadId: string; missingChunks: number[] };
    for (const index of missingChunks) {
      const length = Math.min(600, 700 - index * 600);
      await send('put', `/workouts/${id}/samples/${index}`, {
        uploadId,
        samples: samples(length, index * 600),
      }).expect(200);
    }
    await send('post', `/workouts/${id}/complete`, { uploadId }).expect(200);
  }

  test('empty account documents and proposed workouts cover the null paths', async () => {
    const user = randomUUID();
    await request(app).get('/api/settings').set('Authorization', auth(user)).expect(200);
    await request(app).get('/api/profile').set('Authorization', auth(user)).expect(200);
    await request(app).get('/api/layout').set('Authorization', auth(user)).expect(200);
    await request(app).get('/api/training').set('Authorization', auth(user)).expect(200);
    await request(app).put('/api/layout').set('Authorization', auth(user)).send({ tileIds: ['pace'] }).expect(200);
    await request(app)
      .post('/api/training/band-changes')
      .set('Authorization', auth(user))
      .send({ kind: 'accept', at: Date.now(), change: { pace: 140 } })
      .expect(200);

    await expect(saveProposedWorkout(user)).rejects.toThrow(/no workout/);
    expect(await readProposedWorkoutForCoach(user)).toBeNull();
    const proposed = await proposeWorkout(user, {
      draft: {
        blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 900 }] }],
        why: 'Easy.',
      },
    });
    expect(proposed.why).toBe('Easy.');
    expect(await readProposedWorkoutForCoach(user)).toEqual(expect.objectContaining({ draft: expect.any(Object) }));
    await saveProposedWorkout(user);
    const plain = await proposeWorkout(user, {
      draft: {
        blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 900 }] }],
        why: 'Easy again.',
      },
    });
    await getAccountStore().putJsonDocument(user, PROPOSED_WORKOUT_KEY, { workout: plain.workout }, 1);
    expect(await readProposedWorkoutForCoach(user)).toEqual(
      expect.objectContaining({ blocks: expect.any(Array) })
    );
    await request(app).get('/api/training/band-changes').set('Authorization', auth(user)).expect(200);
    const libraryWorkout = (
      await proposeWorkout(user, {
        draft: {
          blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 600 }] }],
          why: 'Library.',
        },
      })
    ).workout;
    await request(app)
      .put(`/api/library/${libraryWorkout.id}`)
      .set('Authorization', auth(user))
      .send({ workout: libraryWorkout })
      .expect(200);

    await expect(convertPlanSessions(user, [])).rejects.toThrow(/1 to/);
    await expect(
      convertPlanSessions(user, [{ draft: { blocks: [] } }])
    ).rejects.toThrow();
    await expect(
      convertPlanSessions(user, [
        {
          draft: {
            blocks: [{ repeat: 1, steps: [{ effort: 'hard', endsBy: 'time', amount: 50 * 60 }] }],
            why: 'Too long.',
          },
        },
      ])
    ).rejects.toThrow(/minutes|30|new/i);
    const fitted = await convertPlanSessions(
      user,
      [
        {
          draft: {
            blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 20 * 60 }] }],
            why: 'Easy.',
          },
          availableSeconds: 22 * 60,
        },
      ],
      { fitDuration: true }
    );
    expect(fitted.sessions).toHaveLength(1);
  });

  test('recent workouts change allowed load, hard sessions, and best paces', async () => {
    const user = randomUUID();
    await request(app)
      .put('/api/settings')
      .set('Authorization', auth(user))
      .send({ stravaSportType: 'Kayaking' })
      .expect(200);
    await request(app)
      .put('/api/profile')
      .set('Authorization', auth(user))
      .send({
        profile: { birthYear: 1992, maxHeartRate: { bpm: 180, source: 'age' } },
        hrZones: { maxHr: 182 },
      })
      .expect(200);
    await request(app)
      .put('/api/training')
      .set('Authorization', auth(user))
      .send({ bands: { Kayaking: { value: 40 } } })
      .expect(200);

    const now = Date.now();
    await saveWorkout(user, 'history-one', {}, now - 2 * 86_400_000);
    await saveWorkout(
      user,
      'history-two',
      {
        effortRating: 4,
        calculated: {
          version: 2,
          effort: { even: true, activeSeconds: 700, sustainedHr: 170, bestSpeed: { 60: 4.2 } },
        },
      },
      now - 3 * 86_400_000
    );
    await saveWorkout(
      user,
      'history-three',
      {
        effortRating: null,
        calculated: { version: 2, effort: { even: false, activeSeconds: 200 } },
      },
      now - 10 * 86_400_000
    );
    await saveWorkout(user, 'history-four', { calculated: null }, now - 40 * 86_400_000);

    const context = await loadWorkoutBuildContext(user, 'good', now);
    expect(context.load.history.length).toBeGreaterThanOrEqual(3);
    expect(context.model.allowedLoad.newUser).toBe(false);
    expect(context.model.bands.thresholdPaceSecondsPer500m).toBeNull();
    expect(Object.keys(context.load.bestPaceSecondsPer500m ?? {}).length).toBeGreaterThan(0);

    await request(app).put('/api/ai/consent').set('Authorization', auth(user)).send({ enabled: true });
    const rest = await request(app)
      .post('/api/ai/workouts/today')
      .set('Authorization', auth(user))
      .send({
        feeling: 'ill',
        otherTraining: 'none',
        workoutIds: ['builtin-easy-20'],
      })
      .expect(200);
    expect(rest.body.restOnly).toBe(true);

    const pain = await request(app)
      .post('/api/ai/workouts/today')
      .set('Authorization', auth(user))
      .send({
        feeling: 'pain',
        otherTraining: 'none',
        workoutIds: ['builtin-easy-20'],
      })
      .expect(200);
    expect(pain.body.restOnly).toBe(true);
  });
});
