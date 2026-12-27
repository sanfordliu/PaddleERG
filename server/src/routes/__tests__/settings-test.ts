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
import { createApp } from '../../app';

const prev = { ...process.env };
const endpoint = process.env.DATA_TEST_ENDPOINT;

(endpoint ? describe : describe.skip)('Settings routes with DynamoDB Local', () => {
  const table = `settings-${randomUUID()}`;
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

  test('Coaching AI disclaimer acceptance is stored on account settings', async () => {
    const user = randomUUID();
    const saved = await request(app)
      .put('/api/settings')
      .set('Authorization', auth(user))
      .send({ shareOnSave: true, stravaSportType: 'Rowing', coachingAiDisclaimerAccepted: true })
      .expect(200);
    const after = await request(app).get('/api/settings').set('Authorization', auth(user)).expect(200);
    expect(after.body.data).toMatchObject({
      shareOnSave: true,
      stravaSportType: 'Rowing',
      coachingAiDisclaimerAccepted: true,
    });

    await request(app)
      .put('/api/settings')
      .set('Authorization', auth(user))
      .send({ shareOnSave: false, version: saved.body.version })
      .expect(200);
    const kept = await request(app).get('/api/settings').set('Authorization', auth(user)).expect(200);
    expect(kept.body.data).toMatchObject({
      shareOnSave: false,
      stravaSportType: 'Rowing',
      coachingAiDisclaimerAccepted: true,
    });
  });
});
