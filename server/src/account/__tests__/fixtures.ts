import { createSign, generateKeyPairSync } from 'crypto';
import { CreateTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { getAccessTokenVerifier } from '../auth';
import type { SampleChunk } from '../samples';

export const POOL = 'us-east-1_TestPool1';
export const CLIENT = 'test-client-id';
export const ISSUER = `https://cognito-idp.us-east-1.amazonaws.com/${POOL}`;

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const strangerKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });

export function configureCognito() {
  Object.assign(process.env, {
    COGNITO_REGION: 'us-east-1',
    COGNITO_USER_POOL_ID: POOL,
    COGNITO_CLIENT_ID: CLIENT,
    COGNITO_CLIENT_SECRET: 'secret',
    COGNITO_DOMAIN: 'paddleerg.auth.us-east-1.amazoncognito.com',
  });
}

/** Lets the verifier check test tokens without fetching keys from Cognito. */
export function trustTestKeys() {
  const jwk = keys.publicKey.export({ format: 'jwk' });
  getAccessTokenVerifier().cacheJwks({
    keys: [{ ...jwk, kid: 'test', alg: 'RS256', use: 'sig' } as never],
  });
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export function token(
  sub: string,
  claims: Record<string, unknown> = {},
  { forged = false, alg = 'RS256' } = {}
) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub,
    iss: ISSUER,
    client_id: CLIENT,
    token_use: 'access',
    scope: 'openid',
    iat: now,
    exp: now + 3600,
    ...claims,
  };
  const body = `${encode({ alg, kid: 'test' })}.${encode(payload)}`;
  if (alg === 'none') return `${body}.AA`;
  const key = (forged ? strangerKeys : keys).privateKey;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(key, 'base64url')}`;
}

/** Must match the table in infra/data/main.tf. */
export async function createLocalTable(endpoint: string, tableName: string) {
  const client = new DynamoDBClient({ region: 'us-east-1', endpoint });
  await client.send(
    new CreateTableCommand({
      TableName: tableName,
      BillingMode: 'PAY_PER_REQUEST',
      KeySchema: [
        { AttributeName: 'pk', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' },
      ],
      AttributeDefinitions: ['pk', 'sk', 'listKey'].map((AttributeName) => ({
        AttributeName,
        AttributeType: 'S' as const,
      })),
      LocalSecondaryIndexes: [
        {
          IndexName: 'byListKey',
          KeySchema: [
            { AttributeName: 'pk', KeyType: 'HASH' },
            { AttributeName: 'listKey', KeyType: 'RANGE' },
          ],
          Projection: { ProjectionType: 'ALL' },
        },
      ],
    })
  );
  client.destroy();
}

export const START = 1_790_000_000_000;

export function samples(length: number, from = 0): SampleChunk {
  const column = (value: (i: number) => number | null) =>
    Array.from({ length }, (_, i) => value(from + i));
  return {
    t: Array.from({ length }, (_, i) => START + (from + i) * 1000 + (i % 7)),
    elapsedSeconds: column((i) => i),
    distanceMeters: column((i) => Math.round(i * 33) / 10),
    strokeRateSpm: column((i) => 60 + (i % 9) / 2),
    strokeCount: column((i) => i),
    instantaneousPaceSecondsPer500m: column((i) => 150 + (i % 11)),
    instantaneousPowerWatts: column((i) => (i % 50 === 0 ? null : 90 + (i % 13))),
    totalEnergyKcal: column((i) => Math.floor(i / 6)),
    heartRateBpm: column((i) => 120 + (i % 30)),
    resistanceLevel: column(() => 5),
  };
}

export function workout(sampleCount: number, startedAt = START) {
  return {
    summary: {
      formatVersion: 1,
      appVersion: '1.0.0',
      source: 'paddleerg',
      sportType: 'Kayaking',
      startedAt,
      endedAt: startedAt + sampleCount * 1000,
      timeZone: 'America/Toronto',
      activeSeconds: sampleCount,
      totalsFrom: 'session',
      distanceMeters: 3300.5,
      strokeCount: 1000,
      energyKcal: 200,
      averagePaceSecondsPer500m: 151.2345,
      bestPaceSecondsPer500m: 140,
      averagePowerWatts: 95,
      bestPowerWatts: 130,
      averageStrokeRateSpm: 62,
      bestStrokeRateSpm: 71.5,
      heartRateSource: 'strap',
      averageHeartRateBpm: 135,
      maxHeartRateBpm: 160,
      heartRateGoodShare: 0.98,
      ergName: 'KayakFirst',
      resistanceLevel: 5,
      plannedName: '2 x 5 min',
    },
    effortRating: 6,
    notes: 'private note',
    excludedFromBands: false,
    calculated: { version: 1, bests: [{ seconds: 60, watts: 120.123456789 }] },
    detail: {
      pauses: [{ startedAt: startedAt + 1000, endedAt: startedAt + 2000 }],
      structured: {
        workout: {
          version: 1,
          id: 'preset-1',
          name: '2 x 5 min',
          blocks: [
            {
              repeat: 2,
              steps: [
                {
                  kind: 'paddle',
                  end: { type: 'time', seconds: 300 },
                  target: { type: 'pace', secondsPer500m: 150 },
                },
                { kind: 'rest', end: { type: 'manual' }, target: null },
              ],
            },
          ],
          skipLastRest: true,
        },
        steps: [
          {
            index: 0,
            blockIndex: 0,
            stepIndex: 0,
            round: 1,
            kind: 'paddle',
            outcome: 'completed',
            seconds: 300.4,
            meters: 1000,
            strokes: 300,
            averagePaceSecondsPer500m: 150.2,
            averageHeartRateBpm: 140,
            maxHeartRateBpm: 150,
          },
        ],
      },
      bands: { version: 1, heartRate: [100, 120, 140] },
    },
    sampleCount,
  };
}
