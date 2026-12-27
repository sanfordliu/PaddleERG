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

export interface ModelTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ModelToolCall {
  id: string;
  name: string;
  input: unknown;
}

export type ModelChatMessage =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; toolCalls?: ModelToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; result: unknown };

export interface ModelChatRequest {
  system: string;
  messages: ModelChatMessage[];
  tools: ModelTool[];
}

export interface ModelChatReply extends ModelReply {
  toolCalls: ModelToolCall[];
}

export interface ModelClient {
  complete(request: ModelRequest): Promise<ModelReply>;
  completeChat?(request: ModelChatRequest): Promise<ModelChatReply>;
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
  async completeChat(request: ModelChatRequest): Promise<ModelChatReply> {
    const last = request.messages[request.messages.length - 1];
    const lastUser = [...request.messages].reverse().find((message) => message.role === 'user');
    const text = lastUser && lastUser.role === 'user' ? lastUser.text : '';
    if (last?.role === 'tool') {
      return {
        text: 'Saved. You can keep talking, or open a saved workout in the editor.',
        toolCalls: [],
        inputTokens: 40,
        outputTokens: 20,
      };
    }
    if (/save|write|goal/i.test(text) && request.tools.some((tool) => tool.name === 'write_goals')) {
      return {
        text: '',
        toolCalls: [{ id: 'call-goal', name: 'write_goals', input: { text } }],
        inputTokens: 40,
        outputTokens: 20,
      };
    }
    if (/workout|session|train/i.test(text) && request.tools.some((tool) => tool.name === 'write_workouts')) {
      return {
        text: '',
        toolCalls: [
          {
            id: 'call-workout',
            name: 'write_workouts',
            input: {
              draft: {
                blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 1200 }] }],
                why: 'An easy session that fits today.',
              },
            },
          },
        ],
        inputTokens: 40,
        outputTokens: 20,
      };
    }
    return {
      text: 'I can help write your goal or build a workout. Code still sets paces and names.',
      toolCalls: [],
      inputTokens: 40,
      outputTokens: 24,
    };
  }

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

  async completeChat(request: ModelChatRequest): Promise<ModelChatReply> {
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
    const messages = request.messages.map((message) => {
      if (message.role === 'user') {
        return { role: 'user' as const, content: [{ text: message.text }] };
      }
      if (message.role === 'tool') {
        return {
          role: 'user' as const,
          content: [
            {
              toolResult: {
                toolUseId: message.toolCallId,
                content: [
                  {
                    json:
                      message.result &&
                      typeof message.result === 'object' &&
                      !Array.isArray(message.result)
                        ? (message.result as Record<string, unknown>)
                        : { result: message.result },
                  },
                ],
              },
            },
          ],
        };
      }
      const content: Record<string, unknown>[] = [];
      if (message.text) content.push({ text: message.text });
      for (const call of message.toolCalls ?? []) {
        content.push({ toolUse: { toolUseId: call.id, name: call.name, input: call.input } });
      }
      return { role: 'assistant' as const, content };
    });
    const response = await client.send(
      new ConverseCommand({
        modelId,
        system: [{ text: request.system }],
        messages: messages as never,
        toolConfig: {
          tools: request.tools.map((tool) => ({
            toolSpec: {
              name: tool.name,
              description: tool.description,
              inputSchema: { json: tool.inputSchema },
            },
          })),
        } as never,
        inferenceConfig: { maxTokens: AI_LIMITS.maxOutputTokens, temperature: 0.2 },
        ...(Object.keys(extra).length ? { additionalModelRequestFields: extra as never } : {}),
      })
    );
    const parts = response.output?.message?.content ?? [];
    const text = parts.map((part) => part.text ?? '').join('');
    const toolCalls = parts.flatMap((part) => {
      const use = (part as { toolUse?: { toolUseId?: string; name?: string; input?: unknown } }).toolUse;
      if (!use?.toolUseId || !use.name) return [];
      return [{ id: use.toolUseId, name: use.name, input: use.input ?? {} }];
    });
    return {
      text,
      toolCalls,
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
