import { randomUUID } from 'crypto';
import {
  configureCognito,
  createLocalTable,
  trustTestKeys,
} from '../../account/__tests__/fixtures';
import { getAccountStore, PROFILE_KEY, SETTINGS_KEY, TRAINING_KEY, resetAccountStoreCache } from '../../account/store';
import { callMcpTool, prepareLibraryWorkout } from '../tools';
import { convertAiDraft } from '@paddleerg/shared';

const prev = { ...process.env };
const endpoint = process.env.DATA_TEST_ENDPOINT;

(endpoint ? describe : describe.skip)('MCP tools with DynamoDB Local', () => {
  const table = `tools-${randomUUID()}`;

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
  });

  afterAll(() => {
    process.env = prev;
    resetAccountStoreCache();
  });

  test('tools read empty accounts and reject bad writes', async () => {
    const user = randomUUID();
    await expect(callMcpTool(user, 'read_activity', {})).resolves.toEqual([]);
    await expect(callMcpTool(user, 'read_athlete_profile', {})).resolves.toMatchObject({
      ageRange: null,
      maxHeartRateBpm: null,
    });
    await expect(callMcpTool(user, 'read_goals', {})).resolves.toEqual({ text: null });
    await expect(callMcpTool(user, 'write_goals', { text: 1 })).rejects.toThrow(/Goal text/);
    await expect(callMcpTool(user, 'read_workouts', {})).resolves.toEqual(
      expect.objectContaining({ saved: [] })
    );
    await expect(callMcpTool(user, 'read_bands', {})).resolves.toEqual(
      expect.objectContaining({ paceBands: {} })
    );
    await expect(callMcpTool(user, 'read_load', {})).resolves.toEqual(
      expect.objectContaining({ allowedLoad: expect.any(Object) })
    );
    await expect(callMcpTool(user, 'read_safety', {})).resolves.toEqual({ acknowledged: false });
    await expect(callMcpTool(user, 'nope', {})).rejects.toThrow(/Unknown tool/);
    await expect(callMcpTool(user, 'write_workouts', { draft: { blocks: [] } })).rejects.toThrow();
    await expect(callMcpTool(user, 'write_workouts', { workout: { id: 'bad' } })).rejects.toThrow();
    await expect(
      prepareLibraryWorkout(user, {
        id: 'short',
        draft: { blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 600 }] }], why: 'Easy.' },
      })
    ).resolves.toEqual(expect.objectContaining({ ai: expect.any(Object) }));
  });

  test('tools read a filled profile, library variants, and skip unreadable workouts', async () => {
    const user = randomUUID();
    const store = getAccountStore();
    await store.putJsonDocument(
      user,
      PROFILE_KEY,
      {
        profile: {
          birthYear: 1984,
          gender: 'other',
          fitnessLevel: 'advanced',
          restingHeartRateBpm: 'nope',
          maxHeartRate: { bpm: 176, source: 'measured' },
        },
        hrZones: { maxHr: 180 },
        bands: {},
      },
      null
    );
    await store.putJsonDocument(user, SETTINGS_KEY, { stravaSportType: 'Kayaking' }, null);
    await store.putJsonDocument(user, TRAINING_KEY, { bands: { Kayaking: { value: 145 } } }, null);

    const draft = {
      blocks: [{ repeat: 1, steps: [{ effort: 'easy' as const, endsBy: 'time' as const, amount: 900 }] }],
      why: 'Easy.',
    };
    const converted = convertAiDraft(draft, { id: 'libraryid01', thresholdPaceSecondsPer500m: 145 });
    if (!converted.ok) throw new Error('convert');
    await store.putJsonDocument(user, 'LIBRARY#libraryid01', { workout: converted.workout, ai: { draft } }, null);
    await store.putJsonDocument(user, 'LIBRARY#brokenid02', { workout: { id: 'nope' } }, null);
    await store.putJsonDocument(user, 'LIBRARY#plainid003', converted.workout, null);

    const profile = (await callMcpTool(user, 'read_athlete_profile', {})) as {
      ageRange: string;
      maxHeartRateSource: string | null;
      sport: string;
    };
    expect(profile.ageRange).toBe('40-49');
    expect(profile.maxHeartRateSource).toBe('measured');
    expect(profile.sport).toBe('Kayaking');

    const workouts = (await callMcpTool(user, 'read_workouts', {})) as { saved: { id: string }[] };
    expect(workouts.saved.map((item) => item.id).sort()).toEqual(['libraryid01', 'plainid003']);

    const saved = await callMcpTool(
      user,
      'write_workouts',
      {
        id: 'chosenid99',
        workout: converted.workout,
      },
      false
    );
    expect(saved).toEqual(expect.objectContaining({ id: 'chosenid99' }));
    await callMcpTool(user, 'write_goals', { text: 'Keep the habit.' });
    await expect(callMcpTool(user, 'read_bands', {})).resolves.toEqual(
      expect.objectContaining({ targets: {} })
    );
  });
});
