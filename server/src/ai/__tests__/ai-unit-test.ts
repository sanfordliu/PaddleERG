import { getAiConfig, isAiConfigured } from '../config';
import { estimateTokens } from '../limits';
import { modelRequestFields, setModelClient, toConverseMessages } from '../model';
import { costMicros, reserveMicros } from '../prices';
import { containsPrivateData } from '../privacy';

const prev = { ...process.env };

afterEach(() => {
  process.env = { ...prev };
  setModelClient(null);
});

test('AI stays off unless the switch and a model path are set', () => {
  process.env.AI_ENABLED = 'false';
  process.env.BEDROCK_ROLE_ARN = 'arn:aws:iam::1:role/paddleerg-bedrock';
  expect(isAiConfigured()).toBe(false);
  process.env.AI_ENABLED = 'true';
  delete process.env.BEDROCK_ROLE_ARN;
  delete process.env.AI_FAKE_MODEL;
  expect(isAiConfigured()).toBe(false);
  process.env.AI_FAKE_MODEL = 'true';
  process.env.NODE_ENV = 'test';
  expect(isAiConfigured()).toBe(true);
  process.env.NODE_ENV = 'production';
  expect(getAiConfig().fakeModel).toBe(false);
});

test('Converse turns keep user and assistant roles alternating', () => {
  const first = toConverseMessages([
    { role: 'user', text: 'The athlete opened this chat to set a goal.' },
    { role: 'assistant', text: 'Tell me the goal in your own words. I can help write it and save it.' },
    { role: 'user', text: 'I want to achieve 500m in 2' },
  ]);
  expect(first.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);

  const withoutGreeting = toConverseMessages([
    { role: 'user', text: 'The athlete opened this chat to set a goal.' },
    { role: 'user', text: 'I want to achieve 500m in 2' },
  ]);
  expect(withoutGreeting).toHaveLength(1);
  expect(withoutGreeting[0]?.role).toBe('user');
  expect(withoutGreeting[0]?.content).toHaveLength(2);

  const afterTools = toConverseMessages([
    { role: 'user', text: 'The athlete opened this chat to set a goal.' },
    { role: 'assistant', text: 'Tell me the goal in your own words. I can help write it and save it.' },
    { role: 'user', text: 'I want to achieve 500m in 2' },
    {
      role: 'assistant',
      text: '',
      toolCalls: [
        { id: 'call-goals', name: 'read_goals', input: {} },
        { id: 'call-activity', name: 'read_activity', input: {} },
      ],
    },
    { role: 'tool', toolCallId: 'call-goals', name: 'read_goals', result: { text: '' } },
    { role: 'tool', toolCallId: 'call-activity', name: 'read_activity', result: [] },
  ]);
  expect(afterTools.map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user']);
  expect(afterTools[4]?.content).toHaveLength(2);
  expect(afterTools[4]?.content.every((part) => 'toolResult' in part)).toBe(true);
});

test('an empty model setting uses Nemotron Super', () => {
  delete process.env.BEDROCK_MODEL_ID;
  expect(getAiConfig().modelId).toBe('nvidia.nemotron-super-3-120b');
  expect(costMicros(getAiConfig().modelId, 1000, 1000)).toBe(800);
});

test('Haiku turns thinking off and Nemotron turns reasoning off', () => {
  expect(modelRequestFields('us.anthropic.claude-haiku-5-5')).toEqual({
    thinking: { type: 'disabled' },
  });
  expect(modelRequestFields('nvidia.nemotron-super-3-120b')).toEqual({
    reasoning: { effort: 'none' },
  });
});

test('a reserved call covers the token caps and one retry', () => {
  expect(reserveMicros('us.anthropic.claude-haiku-5-5')).toBe(
    costMicros('us.anthropic.claude-haiku-5-5', 8000, 3000) * 2
  );
  expect(costMicros('us.anthropic.claude-haiku-5-5', 1000, 1000)).toBe(660);
  expect(estimateTokens('finished numbers')).toBeGreaterThan(0);
});

test('private fields stay out of AI requests', () => {
  expect(containsPrivateData({ sport: 'Rowing' })).toBeNull();
  expect(containsPrivateData({ email: 'a@b.c' })).toBe('email');
  expect(containsPrivateData({ note: 'from strava' })).toBe('note');
});
