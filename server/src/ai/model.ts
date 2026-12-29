import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromTemporaryCredentials } from '@aws-sdk/credential-providers';
import { BACKUP_MODEL_ID, getAiConfig } from './config';
import { AI_LIMITS } from './limits';
import { PLAN_LIMITS } from './plan';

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
  maxTokens?: number;
  signal?: AbortSignal;
  coachingIntent?: 'goal' | 'workout' | 'plan';
  /** Use a direct response for a short final reply or a retry after excessive reasoning. */
  disableReasoning?: boolean;
  /** The tool Nemotron should call when the current step requires a structured proposal. */
  requiredTool?: string;
}

export interface ConverseMessage {
  role: 'user' | 'assistant';
  content: Record<string, unknown>[];
}

export interface ModelChatReply extends ModelReply {
  toolCalls: ModelToolCall[];
  stopReason?: string;
  reasoningCharacters?: number;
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

/** Local and test simulation only. Production always uses Bedrock. */
class FakeModel implements ModelClient {
  async completeChat(request: ModelChatRequest): Promise<ModelChatReply> {
    const has = (name: string) => request.tools.some((tool) => tool.name === name);
    const last = request.messages[request.messages.length - 1];
    const drafting = has('write_training_goal') && !has('write_plan');
    const writingWorkouts =
      has('write_plan') && last?.role === 'tool' && last.name === 'write_training_goal';
    if (!drafting && !writingWorkouts) {
      return this.completeFakeChat(request);
    }
    // Simulate the two planning steps using the same generated plan.
    const conversation = request.messages.filter(
      (message) => message.role === 'user' || (message.role === 'assistant' && !message.toolCalls)
    );
    const generated = await this.completeFakeChat({
      ...request,
      messages: conversation,
      tools: [{ name: 'write_plan', description: '', inputSchema: {} }],
    });
    const call = generated.toolCalls[0];
    if (call?.name !== 'write_plan') return generated;
    const { goal, trainingPlan, availableMinutes, daysPerWeek, workouts } = call.input as Record<
      string,
      unknown
    >;
    return {
      ...generated,
      toolCalls: drafting
        ? [
            {
              id: 'call-write_training_goal',
              name: 'write_training_goal',
              input: { goal, trainingPlan, availableMinutes, daysPerWeek },
            },
          ]
        : [{ ...call, input: { workouts } }],
    };
  }

  private async completeFakeChat(request: ModelChatRequest): Promise<ModelChatReply> {
    const reply = (text: string, name?: string, input?: unknown): ModelChatReply => ({
      text,
      toolCalls: name ? [{ id: `call-${name}`, name, input }] : [],
      inputTokens: 40,
      outputTokens: 20,
    });
    const last = request.messages[request.messages.length - 1];
    if (last?.role === 'tool') {
      const result = last.result as Record<string, unknown> | null;
      if (result && typeof result.error === 'string') return reply(result.error);
      if (last.name === 'write_plan') return reply('Here is a plan of workouts. Accept the plan to put it on Home.');
      if (last.name === 'write_workouts') return reply('Here is a workout. Save it to add it to your library, or ask for a change.');
      return reply('Saved. You can keep talking about your goal.');
    }
    const history = request.messages.filter(
      (message): message is Extract<ModelChatMessage, { role: 'user' | 'assistant' }> =>
        message.role === 'user' || message.role === 'assistant'
    );
    const users = history.filter((message) => message.role === 'user').map((message) => message.text);
    const text = users[users.length - 1] ?? '';
    const joined = users.join('\n');
    const previous = history[history.length - 2];
    const answering = previous?.role === 'assistant' && previous.text.includes('?');
    const has = (name: string) => request.tools.some((tool) => tool.name === name);
    const ask = (prompt: string, choices: string[]) => reply('', 'ask_question', { prompt, choices });

    if (has('write_plan')) {
      const timeframe = /\d+\s*(weeks?|months?|years?)|no set date|this summer|this winter/i.test(joined);
      const frequency = /(\d+|one|two|three|four|five|six|seven)\s*(times|days)|once a week|daily/i.test(joined);
      if (!timeframe) return ask('How long do you have to reach this goal?', ['About 4 weeks', 'About 8 weeks', 'About 12 weeks', 'No set date']);
      if (!frequency) return ask('How many days a week can you train?', ['Two times a week', 'Three times a week', 'Four times a week', 'Five times a week']);
      const durationMatch = joined.match(/(\d+)\s*(weeks?|months?|years?)/i);
      const unit = durationMatch?.[2].toLowerCase() ?? '';
      const weeks = durationMatch
        ? Math.round(
            Number(durationMatch[1]) *
              (unit.startsWith('year') ? 52 : unit.startsWith('month') ? 52 / 12 : 1)
          )
        : /no set date/i.test(joined)
          ? null
          : 8;
      const daysMatch = joined.match(/(\d+|two|three|four|five)\s*(times|days)/i);
      const words: Record<string, number> = { two: 2, three: 3, four: 4, five: 5 };
      const daysPerWeek = daysMatch ? words[daysMatch[1].toLowerCase()] ?? Number(daysMatch[1]) : 3;
      const duration = [...joined.matchAll(/(\d+)\s*(?:min|mins|minute|minutes)\b/gi)].pop();
      if (!duration) {
        return ask(
          'How much time do you have for each workout, including warm-up and cool-down?',
          ['20 minutes', '30 minutes', '45 minutes', '60 minutes']
        );
      }
      const availableMinutes = Number(duration[1]);
      const count = Math.min(PLAN_LIMITS.sessions, (weeks ?? 8) * daysPerWeek);
      const groups = [
        { effort: 'easy', why: 'Build an aerobic base and practise consistent technique.' },
        { effort: 'steady', why: 'Develop endurance for your goal.' },
      ];
      const first = Math.ceil(count / 2);
      const edge = Math.min(5, Math.floor(availableMinutes / 6));
      const workouts = groups
        .map((group, index) => ({
          sessions: index === 0 ? first : count - first,
          steps:
            edge > 0
              ? [
                  { effort: 'easy', minutes: edge },
                  { effort: group.effort, minutes: availableMinutes - 2 * edge },
                  { effort: 'easy', minutes: edge },
                ]
              : [{ effort: group.effort, minutes: availableMinutes }],
          why: group.why,
        }))
        .filter((group) => group.sessions > 0);
      return reply('', 'write_plan', {
        goal: (users[0] ?? 'Your goal').replace(/\s+/g, ' ').trim(),
        trainingPlan:
          `Build the endurance and consistent technique needed to reach this goal. Train ${daysPerWeek} times a week for ${availableMinutes} minutes per workout, and compare progress with retests every four weeks.\nFirst phase: build an aerobic base with easy paddling and focus on a stable posture, a clean catch and a smooth finish.\nSecond phase: develop endurance with steady paddling, keeping a warm-up and cool-down in every workout.\nStart with a baseline test to set your targets, and use retests every four weeks to adjust them.`,
        availableMinutes,
        daysPerWeek,
        workouts,
      });
    }

    if (has('write_workouts')) {
      const intervals = /interval|rounds of/i.test(joined);
      if (intervals && !/rest|recover|\d+\s*(seconds?|minutes?|mins?)\s+easy/i.test(joined)) {
        return ask('How long should the rest be between rounds?', ['30 seconds', '1 minute', '1 minute easy', '2 minutes']);
      }
      if (!answering && text.trim().length < 12) {
        return ask('What kind of session do you want?', ['An easy steady paddle', 'Intervals with rests', 'A longer endurance session']);
      }
      const duration = [
        ...joined.matchAll(/(\d+)\s*(?:min|mins|minute|minutes)\b(?!\s+easy)/gi),
      ].pop();
      if (!duration) {
        return ask(
          'How much time do you have for this workout, including warm-up and cool-down?',
          ['20 minutes', '30 minutes', '45 minutes', '60 minutes']
        );
      }
      const availableMinutes = Number(duration[1]);
      if (intervals && availableMinutes > 15) {
        const remaining = availableMinutes - 15;
        return reply('', 'write_workouts', {
          availableMinutes,
          steps: [
            { effort: 'easy', minutes: remaining / 2 },
            { effort: 'steady', minutes: 2, repeat: 5, recoveryMinutes: 1 },
            { effort: 'easy', minutes: remaining / 2 },
          ],
          why: 'Five rounds of two minutes with rest between them.',
        });
      }
      return reply('', 'write_workouts', {
        availableMinutes,
        steps: [{ effort: 'easy', minutes: availableMinutes }],
        why: 'An easy session that fits today.',
      });
    }

    if (!answering && text.trim().length < 12) {
      return ask('What kind of goal do you want to set?', ['Finish a set distance', 'Build a steady training habit']);
    }
    if (/save|write|goal/i.test(text)) return reply('', 'write_goals', { text });
    return reply('Tell me more about the goal you want to set.');
  }

  async complete(request: ModelRequest): Promise<ModelReply> {
    const today = request.system.includes("pick today's paddle-erg workout");
    const text = today
      ? 'A\nThis session fits today’s load and recent training.'
      : 'AI is unavailable right now';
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
    const nemotronChat = Boolean(request.coachingIntent) && modelId.includes('nemotron');
    // Bedrock enables Nemotron reasoning through reasoning_effort; high is the level that produces reasoning.
    const extra = nemotronChat
      ? { reasoning_effort: request.disableReasoning ? 'none' : 'high' }
      : extraFields(modelId);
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
          ...(nemotronChat && request.requiredTool
            ? { toolChoice: { tool: { name: request.requiredTool } } }
            : {}),
        } as never,
        // NVIDIA recommends these sampling settings for Nemotron 3 Super, including tool use.
        inferenceConfig: {
          maxTokens: request.maxTokens ?? AI_LIMITS.maxOutputTokens,
          ...(nemotronChat ? { temperature: 1.0, topP: 0.95 } : { temperature: 0.2 }),
        },
        ...(Object.keys(extra).length ? { additionalModelRequestFields: extra as never } : {}),
      }),
      { abortSignal: request.signal }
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
      stopReason: response.stopReason,
      reasoningCharacters: parts.reduce(
        (total, part) => total + (part.reasoningContent?.reasoningText?.text?.length ?? 0),
        0
      ),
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
    let value = call.input;
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value) as unknown;
      } catch {
        value = {};
      }
    }
    const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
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
