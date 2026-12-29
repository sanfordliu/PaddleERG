const bedrockSend = jest.fn();
const stsSend = jest.fn();

jest.mock('@aws-sdk/client-bedrock-runtime', () => ({
  BedrockRuntimeClient: jest.fn().mockImplementation(() => ({ send: (...args: unknown[]) => bedrockSend(...args) })),
  ConverseCommand: jest.fn().mockImplementation((input: unknown) => input),
}));
jest.mock('@aws-sdk/client-sts', () => ({
  STSClient: jest.fn().mockImplementation(() => ({ send: (...args: unknown[]) => stsSend(...args) })),
  GetCallerIdentityCommand: jest.fn().mockImplementation((input: unknown) => input),
}));
jest.mock('@aws-sdk/credential-providers', () => ({
  fromTemporaryCredentials: jest.fn(() => async () => ({
    accessKeyId: 'a',
    secretAccessKey: 'b',
  })),
}));

import { checkBedrockIdentity, getModelClient, modelRequestFields, setModelClient } from '../model';

const prev = { ...process.env };

beforeEach(() => {
  bedrockSend.mockReset();
  stsSend.mockReset();
  setModelClient(null);
  process.env.NODE_ENV = 'development';
  process.env.AI_FAKE_MODEL = 'false';
  process.env.AI_ENABLED = 'true';
  process.env.BEDROCK_ROLE_ARN = 'arn:aws:iam::1:role/paddleerg-bedrock';
  process.env.BEDROCK_MODEL_ID = 'nvidia.nemotron-super-3-120b';
});

afterEach(() => {
  process.env = { ...prev };
  setModelClient(null);
});

test('request fields depend on the model family', () => {
  expect(modelRequestFields('anthropic.claude')).toEqual({ thinking: { type: 'disabled' } });
  expect(modelRequestFields('amazon.nova')).toEqual({});
  expect(modelRequestFields('nvidia.nemotron-super-3-120b')).toEqual({ reasoning: { effort: 'none' } });
});

test('Bedrock identity and completions use the mocked clients', async () => {
  stsSend.mockResolvedValueOnce({ Arn: 'arn:aws:sts::1:assumed-role/paddleerg' });
  await expect(checkBedrockIdentity()).resolves.toEqual({
    ok: true,
    arn: 'arn:aws:sts::1:assumed-role/paddleerg',
  });
  stsSend.mockResolvedValueOnce({});
  await expect(checkBedrockIdentity()).resolves.toEqual({ ok: false, arn: null });

  bedrockSend.mockResolvedValueOnce({
    output: { message: { content: [{ text: 'Hello' }, {}] } },
    usage: { inputTokens: 3, outputTokens: 2 },
  });
  const model = getModelClient();
  await expect(model.complete({ system: 'coach', user: 'hi' })).resolves.toMatchObject({
    text: 'Hello',
    inputTokens: 3,
    outputTokens: 2,
  });

  bedrockSend.mockResolvedValueOnce({});
  await expect(model.complete({ system: 'coach', user: 'hi' })).resolves.toMatchObject({
    text: '',
    inputTokens: 0,
    outputTokens: 0,
  });

  process.env.BEDROCK_MODEL_ID = 'amazon.nova-lite';
  bedrockSend.mockResolvedValueOnce({
    output: {
      message: {
        content: [
          { text: 'Done' },
          { toolUse: { toolUseId: '1', name: 'read_goals', input: { a: 1 } } },
          { toolUse: { name: 'missing' } },
          { toolUse: { toolUseId: '2', name: 'read_load' } },
          { reasoningContent: { reasoningText: { text: 'why' } } },
        ],
      },
    },
    stopReason: 'end',
  });
  await expect(
    model.completeChat!({
      system: 'coach',
      messages: [
        { role: 'user', text: 'goal' },
        { role: 'assistant', text: '', toolCalls: [{ id: '1', name: 'read_goals', input: '{"a":1}' }] },
        { role: 'assistant', text: '', toolCalls: [{ id: '2', name: 'read_load', input: [1] }] },
        { role: 'tool', toolCallId: '1', name: 'read_goals', result: 'plain' },
      ],
      tools: [{ name: 'read_goals', description: '', inputSchema: {} }],
      coachingIntent: 'goal',
      requiredTool: 'write_goals',
      maxTokens: 100,
    })
  ).resolves.toMatchObject({ text: 'Done', toolCalls: expect.any(Array) });

  process.env.BEDROCK_MODEL_ID = 'nvidia.nemotron-super-3-120b';
  bedrockSend.mockResolvedValueOnce({ output: { message: { content: [] } } });
  await expect(
    model.completeChat!({
      system: 'coach',
      messages: [{ role: 'user', text: 'goal' }],
      tools: [],
      coachingIntent: 'plan',
      disableReasoning: false,
      requiredTool: 'write_plan',
    })
  ).resolves.toMatchObject({ text: '' });

  delete process.env.BEDROCK_ROLE_ARN;
  await expect(getModelClient().complete({ system: 'c', user: 'u' })).rejects.toThrow(/role/);
  await expect(
    getModelClient().completeChat!({ system: 'c', messages: [], tools: [] })
  ).rejects.toThrow(/role/);
});

test('Bedrock calls stay blocked while tests run against the real environment flag', async () => {
  process.env.NODE_ENV = 'test';
  await expect(getModelClient().complete({ system: 'c', user: 'u' })).rejects.toThrow(/fake model/);
  await expect(
    getModelClient().completeChat!({ system: 'c', messages: [], tools: [] })
  ).rejects.toThrow(/fake model/);
});
