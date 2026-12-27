const trimEnv = (name: string) => process.env[name]?.trim() ?? '';

export const DEFAULT_MODEL_ID = 'us.anthropic.claude-haiku-5-5';
export const BACKUP_MODEL_ID = 'nvidia.nemotron-super-3-120b';

export interface AiConfig {
  /** Global off switch. AI stays off unless this is exactly true. */
  enabled: boolean;
  /** Role the server assumes for Bedrock. Empty means AI cannot call a real model. */
  roleArn: string;
  modelId: string;
  region: string;
  /** Local and test only. Never used in production. */
  fakeModel: boolean;
}

export function getAiConfig(): AiConfig {
  const production = process.env.NODE_ENV === 'production';
  return {
    enabled: trimEnv('AI_ENABLED').toLowerCase() === 'true',
    roleArn: trimEnv('BEDROCK_ROLE_ARN'),
    modelId: trimEnv('BEDROCK_MODEL_ID') || DEFAULT_MODEL_ID,
    region: trimEnv('BEDROCK_REGION') || 'us-east-1',
    fakeModel: !production && trimEnv('AI_FAKE_MODEL').toLowerCase() === 'true',
  };
}

/** AI can run only when the switch is on and a model path is configured. */
export function isAiConfigured(): boolean {
  const config = getAiConfig();
  if (!config.enabled) return false;
  if (config.fakeModel) return true;
  return Boolean(config.roleArn);
}
