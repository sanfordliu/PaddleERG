import { getAiConfig, isAiConfigured } from '../config';
import { estimateTokens } from '../limits';
import { modelRequestFields, setModelClient } from '../model';
import { parseExplanation } from '../parse';
import { costMicros, reserveMicros } from '../prices';
import { containsPrivateData } from '../privacy';
import { bandExplainPrompt } from '../prompt';
import { bandExplainBody } from '../schema';

const prev = { ...process.env };

afterEach(() => {
  process.env = { ...prev };
  setModelClient(null);
});

const sample = {
  sport: 'Rowing' as const,
  paceStatus: 'confident' as const,
  thresholdPaceSecondsPer500m: 140,
  paceBands: [{ name: 'Steady' as const, fastSecondsPer500m: 146, slowSecondsPer500m: 156 }],
  maxHeartRateBpm: 180,
  maxHeartRateSource: 'age' as const,
  ageRange: '30-39' as const,
  heartRateZones: [{ zone: 2, name: 'Easy', lowBpm: 108, highBpm: 126 }],
  recentWorkouts: 4,
  recentHardEfforts: 2,
};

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
});

test('the prompt carries finished numbers and no private fields', () => {
  const body = bandExplainBody.parse(sample);
  const prompt = bandExplainPrompt(body);
  expect(prompt.user).toContain('"thresholdPaceSecondsPer500m":140');
  expect(containsPrivateData(body)).toBeNull();
  expect(containsPrivateData({ email: 'a@b.c' })).toBe('email');
  expect(containsPrivateData({ note: 'from strava' })).toBe('note');
  expect(estimateTokens(prompt.user)).toBeGreaterThan(10);
});

test('the reply parser accepts JSON and rejects private text', () => {
  expect(
    parseExplanation(
      'Here:\n{"meaning":"Easy is slower.","basedOn":"Best efforts.","improve":"Do a long hard effort.","oddWorkout":null}'
    ).meaning
  ).toBe('Easy is slower.');
  expect(() =>
    parseExplanation(
      '{"meaning":"Write to coach@example.com","basedOn":"Best efforts.","improve":"Train.","oddWorkout":null}'
    )
  ).toThrow(/private/);
  expect(() => parseExplanation('not json')).toThrow(/JSON/);
});

test('unknown fields and identifiers are rejected', () => {
  expect(bandExplainBody.safeParse({ ...sample, stravaId: 1 }).success).toBe(false);
  expect(bandExplainBody.safeParse({ ...sample, birthYear: 1990 }).success).toBe(false);
});
