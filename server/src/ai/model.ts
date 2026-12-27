import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromTemporaryCredentials } from '@aws-sdk/credential-providers';
import { BACKUP_MODEL_ID, getAiConfig } from './config';
import { AI_LIMITS } from './limits';

export interface ModelRequest {
  system: string;
  user: string;
}

export interface ModelReply {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface ModelClient {
  complete(request: ModelRequest): Promise<ModelReply>;
}

let override: ModelClient | null = null;

export function setModelClient(client: ModelClient | null): void {
  override = client;
}

function extraFields(modelId: string): Record<string, unknown> {
  if (modelId.includes('anthropic') || modelId.includes('claude')) {
    return { thinking: { type: 'disabled' } };
  }
  if (modelId.includes('nemotron') || modelId === BACKUP_MODEL_ID) {
    return { reasoning: { effort: 'none' } };
  }
  return {};
}

function credentials() {
  const { roleArn, region } = getAiConfig();
  if (!roleArn) return undefined;
  return fromTemporaryCredentials({
    params: { RoleArn: roleArn, RoleSessionName: 'paddleerg-bedrock' },
    clientConfig: { region },
  });
}

/** Free identity check. Does not call a model. */
export async function checkBedrockIdentity(): Promise<{ ok: boolean; arn: string | null }> {
  const { roleArn, region, fakeModel } = getAiConfig();
  if (fakeModel) return { ok: true, arn: 'fake' };
  if (!roleArn) return { ok: false, arn: null };
  const sts = new STSClient({ region, credentials: credentials() });
  const result = await sts.send(new GetCallerIdentityCommand({}));
  return { ok: Boolean(result.Arn), arn: result.Arn ?? null };
}

class FakeModel implements ModelClient {
  async complete(request: ModelRequest): Promise<ModelReply> {
    const goals = request.system.includes('goals conversation');
    const workouts = request.system.includes('design paddle-erg workouts');
    const today = request.system.includes("pick today's paddle-erg workout");
    const easy = (seconds: number, why: string) => ({
      blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: seconds }] }],
      why,
    });
    const text = today
      ? 'A\nThis session fits today’s load and recent training.'
      : goals
      ? JSON.stringify({
          message: 'Thanks. I have enough to summarise this goal.',
          nextQuestion: null,
          goals: {
            goal: 'Train consistently on the erg',
            targetDate: null,
            daysPerWeek: 3,
            minutesPerSession: 30,
            experience: 'intermediate',
            otherTraining: null,
            injuriesOrLimits: null,
            likedWorkouts: null,
            dislikedWorkouts: null,
            sport: null,
          },
        })
      : workouts
        ? JSON.stringify({
            workouts: [
              easy(20 * 60, 'An easy session that fits a new training week.'),
              {
                blocks: [
                  { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 300 }] },
                  {
                    repeat: 4,
                    steps: [
                      { effort: 'steady', endsBy: 'time', amount: 180 },
                      { effort: 'rest', endsBy: 'time', amount: 60 },
                    ],
                  },
                  { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 180 }] },
                ],
                why: 'Steady repeats with easy paddling around them.',
              },
              easy(15 * 60, 'A shorter easy session.'),
            ],
          })
        : JSON.stringify({
            meaning: 'These bands describe easy through hard paddling from the calculated threshold.',
            basedOn: 'Code worked out the numbers from saved workouts and your profile.',
            improve: 'A hard effort of 10 minutes or more would make the pace bands more reliable.',
            oddWorkout: null,
          });
    return {
      text,
      inputTokens: Math.min(AI_LIMITS.maxInputTokens, Math.ceil(request.user.length / 4) + 80),
      outputTokens: 60,
    };
  }
}

class BedrockModel implements ModelClient {
  async complete(request: ModelRequest): Promise<ModelReply> {
    if (process.env.NODE_ENV === 'test') {
      throw new Error('Tests must use a fake model and never call Bedrock');
    }
    const { modelId, region, roleArn } = getAiConfig();
    if (!roleArn) throw new Error('Bedrock role is not set');
    const client = new BedrockRuntimeClient({
      region,
      credentials: credentials(),
      maxAttempts: 1,
    });
    const extra = extraFields(modelId);
    const response = await client.send(
      new ConverseCommand({
        modelId,
        system: [{ text: request.system }],
        messages: [{ role: 'user', content: [{ text: request.user }] }],
        inferenceConfig: { maxTokens: AI_LIMITS.maxOutputTokens, temperature: 0.2 },
        ...(Object.keys(extra).length
          ? { additionalModelRequestFields: extra as never }
          : {}),
      })
    );
    const text = response.output?.message?.content?.map((part) => part.text ?? '').join('') ?? '';
    return {
      text,
      inputTokens: response.usage?.inputTokens ?? 0,
      outputTokens: response.usage?.outputTokens ?? 0,
    };
  }
}

export function getModelClient(): ModelClient {
  if (override) return override;
  if (getAiConfig().fakeModel) return new FakeModel();
  return new BedrockModel();
}

export function modelRequestFields(modelId: string): Record<string, unknown> {
  return extraFields(modelId);
}
