import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromTemporaryCredentials } from '@aws-sdk/credential-providers';
import {
  fallbackQuestion,
  hasPlanFrequency,
  hasPlanTimeframe,
  isVagueChatText,
  planNeedsClarification,
  workoutNeedsClarification,
} from './chatQuestion';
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

export interface ConverseMessage {
  role: 'user' | 'assistant';
  content: Record<string, unknown>[];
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
    const opening = request.messages.find((message) => message.role === 'user');
    const planChat = opening && opening.role === 'user' && /create a plan/i.test(opening.text);
    const workoutChat = opening && opening.role === 'user' && /create a workout/i.test(opening.text);
    if (last?.role === 'tool') {
      return {
        text:
          last.name === 'write_plan'
            ? 'Here is a plan of workouts. Accept the plan to put it on Home.'
            : last.name === 'write_workouts' && workoutChat
              ? 'Here is a workout. Save it to add it to your library, or ask for a change.'
              : 'Saved. You can keep talking, or open a saved workout in the editor.',
        toolCalls: [],
        inputTokens: 40,
        outputTokens: 20,
      };
    }
    const previous = request.messages.length >= 2 ? request.messages[request.messages.length - 2] : undefined;
    const answering = previous?.role === 'assistant' && previous.text.includes('?');
    const history = request.messages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .slice(1)
      .map((message) => ({
        role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
        text: message.text,
      }));
    if (
      planChat &&
      planNeedsClarification(history) &&
      request.tools.some((tool) => tool.name === 'ask_question')
    ) {
      return {
        text: '',
        toolCalls: [{ id: 'call-question', name: 'ask_question', input: fallbackQuestion('plan', history) }],
        inputTokens: 40,
        outputTokens: 20,
      };
    }
    if (planChat && request.tools.some((tool) => tool.name === 'write_plan')) {
      const userLines = history.filter((message) => message.role === 'user').map((message) => message.text);
      const joined = userLines.join('\n');
      const goal = userLines[0]?.trim() || 'Paddle 500 m in 2:00.';
      const weeksMatch = joined.match(/(\d+)\s*weeks?/i);
      const daysMatch = joined.match(/(\d+|two|three|four|five)\s*(times|days)/i);
      const wordDays: Record<string, number> = { two: 2, three: 3, four: 4, five: 5 };
      const weeks = weeksMatch ? Number(weeksMatch[1]) : hasPlanTimeframe(joined) ? 8 : 8;
      const daysRaw = daysMatch?.[1]?.toLowerCase() ?? '3';
      const daysPerWeek = wordDays[daysRaw] ?? (Number(daysRaw) || 3);
      const count = Math.min(24, Math.max(3, weeks * (hasPlanFrequency(joined) ? daysPerWeek : 3)));
      const drafts = [
        {
          blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 1200 }] }],
          why: 'An easy session to start the plan.',
        },
        {
          blocks: [{ repeat: 1, steps: [{ effort: 'steady', endsBy: 'time', amount: 1200 }] }],
          why: 'A steady session in the plan.',
        },
        {
          blocks: [
            {
              repeat: 4,
              steps: [
                { effort: 'threshold', endsBy: 'time', amount: 120 },
                { effort: 'rest', endsBy: 'time', amount: 90 },
              ],
            },
          ],
          why: 'Threshold pieces toward the goal.',
        },
      ];
      return {
        text: '',
        toolCalls: [
          {
            id: 'call-plan',
            name: 'write_plan',
            input: {
              goal: goal.slice(0, 400),
              weeks,
              daysPerWeek,
              sessions: Array.from({ length: count }, (_, index) => ({ draft: drafts[index % drafts.length] })),
            },
          },
        ],
        inputTokens: 40,
        outputTokens: 20,
      };
    }
    if (
      workoutChat &&
      workoutNeedsClarification(history) &&
      request.tools.some((tool) => tool.name === 'ask_question')
    ) {
      return {
        text: '',
        toolCalls: [{ id: 'call-question', name: 'ask_question', input: fallbackQuestion('workout', history) }],
        inputTokens: 40,
        outputTokens: 20,
      };
    }
    if (!answering && isVagueChatText(text) && request.tools.some((tool) => tool.name === 'ask_question')) {
      const intent = workoutChat ? 'workout' : 'goal';
      return {
        text: '',
        toolCalls: [{ id: 'call-question', name: 'ask_question', input: fallbackQuestion(intent) }],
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
    if (
      (/workout|session|train|interval/i.test(text) ||
        (workoutChat && history.some((message) => message.role === 'user'))) &&
      request.tools.some((tool) => tool.name === 'write_workouts')
    ) {
      const joined = history
        .filter((message) => message.role === 'user')
        .map((message) => message.text)
        .join('\n');
      const restSeconds = /30 seconds/i.test(joined)
        ? 30
        : /2 minutes/i.test(joined) && /\brest\b/i.test(joined)
          ? 120
          : 60;
      const intervals = /interval|rounds of/i.test(joined);
      return {
        text: '',
        toolCalls: [
          {
            id: 'call-workout',
            name: 'write_workouts',
            input: {
              draft: intervals
                ? {
                    blocks: [
                      {
                        repeat: 5,
                        steps: [
                          { effort: 'steady', endsBy: 'time', amount: 120 },
                          { effort: 'rest', endsBy: 'time', amount: restSeconds },
                        ],
                      },
                    ],
                    why: 'Five rounds of two minutes with the rest you asked for.',
                  }
                : {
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
    const today = request.system.includes("pick today's paddle-erg workout");
    const text = today
      ? 'A\nThis session fits today’s load and recent training.'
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
    const messages = toConverseMessages(request.messages);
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

function toolResultJson(result: unknown): Record<string, unknown> {
  return result && typeof result === 'object' && !Array.isArray(result)
    ? (result as Record<string, unknown>)
    : { result };
}

function assistantContent(message: Extract<ModelChatMessage, { role: 'assistant' }>): Record<string, unknown>[] {
  const content: Record<string, unknown>[] = [];
  if (message.text) content.push({ text: message.text });
  for (const call of message.toolCalls ?? []) {
    const input = call.input && typeof call.input === 'object' && !Array.isArray(call.input) ? call.input : {};
    content.push({ toolUse: { toolUseId: call.id, name: call.name, input } });
  }
  if (!content.length) content.push({ text: ' ' });
  return content;
}

/**
 * Bedrock Converse rejects consecutive messages with the same role.
 * Tool results are user turns, so several tools from one model step must share one user message.
 * The chat also prepends a user opening line, which must join a following user line when the
 * client history starts with the athlete rather than the greeting.
 */
export function toConverseMessages(messages: ModelChatMessage[]): ConverseMessage[] {
  const mapped: ConverseMessage[] = [];
  for (const message of messages) {
    const next: ConverseMessage =
      message.role === 'user'
        ? { role: 'user', content: [{ text: message.text }] }
        : message.role === 'tool'
          ? {
              role: 'user',
              content: [
                {
                  toolResult: {
                    toolUseId: message.toolCallId,
                    content: [{ json: toolResultJson(message.result) }],
                  },
                },
              ],
            }
          : { role: 'assistant', content: assistantContent(message) };
    const previous = mapped[mapped.length - 1];
    if (previous && previous.role === next.role) previous.content.push(...next.content);
    else mapped.push(next);
  }
  return mapped;
}

export function getModelClient(): ModelClient {
  if (override) return override;
  if (getAiConfig().fakeModel) return new FakeModel();
  return new BedrockModel();
}

export function modelRequestFields(modelId: string): Record<string, unknown> {
  return extraFields(modelId);
}
