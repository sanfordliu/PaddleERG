import { isCognitoConfigured } from '../cognito/config';

const trimEnv = (name: string) => process.env[name]?.trim() ?? '';

export interface DataConfig {
  tableName: string;
  region: string;
  /** Role the server assumes for the table. Empty uses the default AWS credentials. */
  roleArn: string;
  /** DynamoDB Local only. Ignored in production. */
  endpoint: string;
}

/** Storage needs both a table and Cognito, because Cognito supplies the owner of every item. */
export function isStorageConfigured(): boolean {
  return Boolean(trimEnv('DATA_TABLE_NAME')) && isCognitoConfigured();
}

export function getDataConfig(): DataConfig {
  return {
    tableName: trimEnv('DATA_TABLE_NAME'),
    region: trimEnv('DATA_REGION') || 'us-east-1',
    roleArn: trimEnv('DATA_ROLE_ARN'),
    endpoint: process.env.NODE_ENV === 'production' ? '' : trimEnv('DATA_ENDPOINT'),
  };
}

export const ACCOUNT_LIMITS = {
  /** A day of one-second samples, so a session left running can still be saved. */
  samplesPerWorkout: 86_400,
  workouts: 10_000,
  /** About 5,000 hours. */
  samples: 18_000_000,
  /** Unfinished uploads older than this are removed. The device still has its copy. */
  openUploadDays: 30,
  /** Exports running at once on this server. Each user can have one, and holds a few MB. */
  exports: 5,
  /** An export is dropped when the download makes no progress for this long. */
  exportStallMs: 30_000,
  /** Longest an export can take, so slow readers cannot hold every place. */
  exportMs: 30 * 60_000,
  recordBody: '512kb',
  samplesBody: '150kb',
  smallBody: '32kb',
  /** Matches the Lightsail table cap; overridable in tests via DATA_TABLE_*_UNITS_PER_SEC. */
  tableReadsPerSecond: 50,
  tableWritesPerSecond: 50,
} as const;
