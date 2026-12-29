import { getModelClient, setModelClient, toConverseMessages, checkBedrockIdentity } from '../model';
import {
  decode,
  isDegenerateText,
  normalizeDraft,
  record,
  visibleText,
  workoutInput,
} from '../coaching';
import { buildStructuredWorkout } from '../structuredWorkout';
import { estimateTokens, nextUtcDay, nextUtcMonth, utcDay, utcMonth } from '../limits';
import { ageRangeFromBirthYear } from '../known';
import { intensityForDraft } from '../workoutContext';
import { recentBaseline } from '../baseline';
import { claimsFromIdToken, decodeJwtPayload, refreshUsernameFromTokens } from '../../cognito/jwt';
import { parseChatQuestion } from '../chatQuestion';
import { parseTodayPick } from '../todayParse';
import { modelRequestFields } from '../model';

const prev = { ...process.env };

afterEach(() => {
  process.env = { ...prev };
  setModelClient(null);
});

function fakeChat(messages: { role: 'user' | 'assistant' | 'tool'; text?: string; name?: string; result?: unknown }[], tools: string[]) {
  process.env.AI_FAKE_MODEL = 'true';
  process.env.NODE_ENV = 'test';
  process.env.AI_ENABLED = 'true';
  return getModelClient().completeChat!({
    system: 'coach',
    messages: messages.map((message) => {
      if (message.role === 'user') return { role: 'user', text: message.text ?? '' };
      if (message.role === 'tool') {
        return { role: 'tool', toolCallId: 'c', name: message.name ?? '', result: message.result };
      }
      return { role: 'assistant', text: message.text ?? '' };
    }),
    tools: tools.map((name) => ({ name, description: '', inputSchema: {} })),
  });
}

test('the fake model asks for missing plan and workout details', async () => {
  await expect(fakeChat([{ role: 'user', text: 'I want a faster 500' }], ['write_plan'])).resolves.toMatchObject({
    toolCalls: [{ name: 'ask_question' }],
  });
  await expect(
    fakeChat([{ role: 'user', text: 'faster 500 in 8 weeks' }], ['write_plan'])
  ).resolves.toMatchObject({ toolCalls: [{ name: 'ask_question' }] });
  await expect(
    fakeChat([{ role: 'user', text: 'faster 500 in 2 months, three times a week' }], ['write_plan'])
  ).resolves.toMatchObject({ toolCalls: [{ name: 'ask_question' }] });
  const plan = await fakeChat(
    [{ role: 'user', text: 'faster 500 in 1 year, 4 days a week, 18 minutes' }],
    ['write_plan']
  );
  expect(plan.toolCalls[0]?.name).toBe('write_plan');

  const drafted = await getModelClient().completeChat!({
    system: 'coach',
    messages: [{ role: 'user', text: 'faster 500 with no set date, twice a week, 45 minutes' }],
    tools: [
      { name: 'write_training_goal', description: '', inputSchema: {} },
      { name: 'write_plan', description: '', inputSchema: {} },
    ],
  });
  expect(['write_training_goal', 'ask_question', 'write_plan']).toContain(drafted.toolCalls[0]?.name);

  await expect(
    fakeChat([{ role: 'user', text: 'intervals please for 30 minutes' }], ['write_workouts'])
  ).resolves.toMatchObject({ toolCalls: [{ name: 'ask_question' }] });
  await expect(fakeChat([{ role: 'user', text: 'easy' }], ['write_workouts'])).resolves.toMatchObject({
    toolCalls: [{ name: 'ask_question' }],
  });
  await expect(
    fakeChat([{ role: 'user', text: 'an easy steady paddle today' }], ['write_workouts'])
  ).resolves.toMatchObject({ toolCalls: [{ name: 'ask_question' }] });
  const intervals = await fakeChat(
    [{ role: 'user', text: 'intervals with 1 minute rest, 40 minutes' }],
    ['write_workouts']
  );
  expect(intervals.toolCalls[0]?.name).toBe('write_workouts');
  const easy = await fakeChat(
    [{ role: 'user', text: 'an easy steady paddle for 25 minutes' }],
    ['write_workouts']
  );
  expect(easy.toolCalls[0]?.name).toBe('write_workouts');

  await expect(fakeChat([{ role: 'user', text: 'hello' }], [])).resolves.toMatchObject({
    toolCalls: [{ name: 'ask_question' }],
  });
  await expect(
    fakeChat([{ role: 'user', text: 'please save this goal now' }], [])
  ).resolves.toMatchObject({ toolCalls: [{ name: 'write_goals' }] });
  await expect(
    fakeChat(
      [
        { role: 'user', text: 'I want a training habit' },
        { role: 'assistant', text: 'What kind of goal do you want to set?' },
        { role: 'user', text: 'something else entirely' },
      ],
      []
    )
  ).resolves.toMatchObject({ text: expect.stringContaining('Tell me more') });

  await expect(
    fakeChat([{ role: 'tool', name: 'write_plan', result: { error: 'too long' } }], ['write_plan'])
  ).resolves.toMatchObject({ text: 'too long' });
  await expect(
    fakeChat([{ role: 'tool', name: 'write_plan', result: {} }], ['write_plan'])
  ).resolves.toMatchObject({ text: expect.stringContaining('plan of workouts') });
  await expect(
    fakeChat([{ role: 'tool', name: 'write_workouts', result: {} }], ['write_workouts'])
  ).resolves.toMatchObject({ text: expect.stringContaining('workout') });
  await expect(
    fakeChat([{ role: 'tool', name: 'write_goals', result: null }], [])
  ).resolves.toMatchObject({ text: expect.stringContaining('Saved') });

  const model = getModelClient();
  await expect(model.complete({ system: "pick today's paddle-erg workout", user: 'today' })).resolves.toMatchObject({
    text: expect.stringContaining('A\n'),
  });
  await expect(model.complete({ system: 'other', user: 'x' })).resolves.toMatchObject({
    text: 'AI is unavailable right now',
  });
  await expect(checkBedrockIdentity()).resolves.toEqual({ ok: true, arn: 'fake' });

  await expect(
    fakeChat([{ role: 'user', text: 'faster 500 with no set date, once a week, daily 12 minutes' }], ['write_plan'])
  ).resolves.toMatchObject({ toolCalls: [{ name: 'write_plan' }] });
  const shortPlan = await fakeChat(
    [{ role: 'user', text: 'faster 500 in 8 weeks, two times a week, 12 minutes' }],
    ['write_plan']
  );
  expect(shortPlan.toolCalls[0]?.name).toBe('write_plan');
  await expect(
    fakeChat([{ role: 'user', text: 'intervals with 1 minute rest, 12 minutes' }], ['write_workouts'])
  ).resolves.toMatchObject({ toolCalls: [{ name: 'write_workouts' }] });
  await expect(
    fakeChat([{ role: 'user', text: '' }], ['write_plan'])
  ).resolves.toMatchObject({ toolCalls: [{ name: 'ask_question' }] });

  const drafting = await getModelClient().completeChat!({
    system: 'coach',
    messages: [{ role: 'user', text: 'faster 500 in 8 weeks, three times a week, 30 minutes' }],
    tools: [{ name: 'write_training_goal', description: '', inputSchema: {} }],
  });
  expect(drafting.toolCalls[0]?.name).toBe('write_training_goal');
  const writing = await getModelClient().completeChat!({
    system: 'coach',
    messages: [
      { role: 'user', text: 'faster 500 in 8 weeks, three times a week, 30 minutes' },
      { role: 'tool', toolCallId: '1', name: 'write_training_goal', result: { ok: true } },
    ],
    tools: [
      { name: 'write_training_goal', description: '', inputSchema: {} },
      { name: 'write_plan', description: '', inputSchema: {} },
    ],
  });
  expect(writing.toolCalls[0]?.name).toBe('write_plan');
  expect(modelRequestFields('other-model')).toEqual({});
});

test('coaching helpers recover JSON and reject unusable drafts', () => {
  expect(decode('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  expect(decode('{"a":1,}')).toEqual({ a: 1 });
  expect(decode('not json')).toBe('not json');
  expect(record(null)).toEqual({});
  expect(record([1])).toEqual({});
  expect(visibleText('<thinking>secret</thinking>\nHello')).toBe('Hello');
  expect(visibleText('<think>partial')).toBe('');
  expect(isDegenerateText('ok')).toBe(false);
  expect(isDegenerateText('\uFFFD\uFFFD\uFFFD')).toBe(true);
  expect(isDegenerateText(Array.from({ length: 12 }, () => 'same line').join('\n'))).toBe(true);
  expect(isDegenerateText('ab'.repeat(20))).toBe(true);
  expect(() => normalizeDraft({ blocks: 'nope' })).toThrow(/steps array/);
  expect(() => workoutInput({})).toThrow(/steps array/);
  expect(workoutInput({ steps: [{ effort: 'easy', minutes: 10 }] })).toEqual(
    expect.objectContaining({ draft: expect.any(Object) })
  );
});

test('structured workouts reject unsafe or incomplete coach input', () => {
  expect(() => buildStructuredWorkout({ warmup: 20, cooldown: 20, main: [{ effort: 'easy', minutes: 5 }] }, 30 * 60)).toThrow(
    /main set/
  );
  expect(() => buildStructuredWorkout({ main: [] }, 1800)).toThrow(/JSON array/);
  expect(() =>
    buildStructuredWorkout({ pattern: 'pyramid', main: [{ effort: 'easy', minutes: 10 }] }, 1800)
  ).toThrow(/pattern/);
  expect(() =>
    buildStructuredWorkout({ main: [{ effort: 'easy', minutes: 10, pace: 120 }] }, 1800)
  ).toThrow(/paces/);
  expect(() =>
    buildStructuredWorkout({ main: [{ effort: 'easy', minutes: 10, repeat: 0 }] }, 1800)
  ).toThrow(/repeat/);
  expect(() => buildStructuredWorkout({ main: [{ effort: 'sprint', minutes: 10 }] }, 1800)).toThrow(/effort/);
  expect(() => buildStructuredWorkout({ main: [{ effort: 'easy', minutes: 'nope' }] }, 1800)).toThrow(/minutes/);
  const withRecovery = buildStructuredWorkout(
    {
      pattern: 'intervals',
      warmup: [{ minutes: 4 }],
      cooldown: { minutes: 4 },
      main: [{ effort: 'steady', minutes: 3, repeat: 2, recoveryMinutes: 1, recoveryEffort: 'easy' }],
      why: 'Intervals.',
    },
    30 * 60
  );
  expect(withRecovery.blocks.length).toBeGreaterThan(0);
});

test('limit, age, baseline, intensity, and token helpers cover unused defaults', async () => {
  expect(utcDay()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(utcMonth()).toMatch(/^\d{4}-\d{2}$/);
  expect(nextUtcDay()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(nextUtcMonth()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(estimateTokens('abc')).toBe(1);
  expect(ageRangeFromBirthYear('1990')).toBeNull();
  expect(ageRangeFromBirthYear(1990.5)).toBeNull();
  expect(ageRangeFromBirthYear(1800)).toBeNull();
  expect(ageRangeFromBirthYear(new Date().getFullYear() + 1)).toBeNull();
  expect(ageRangeFromBirthYear(new Date().getFullYear() - 15)).toBe('under-20');
  expect(ageRangeFromBirthYear(new Date().getFullYear() - 25)).toBe('20-29');
  expect(ageRangeFromBirthYear(new Date().getFullYear() - 35)).toBe('30-39');
  expect(ageRangeFromBirthYear(new Date().getFullYear() - 45)).toBe('40-49');
  expect(ageRangeFromBirthYear(new Date().getFullYear() - 55)).toBe('50-59');
  expect(ageRangeFromBirthYear(new Date().getFullYear() - 65)).toBe('60-69');
  expect(ageRangeFromBirthYear(new Date().getFullYear() - 75)).toBe('70-plus');
  expect(recentBaseline(null)).toBe(false);
  expect(recentBaseline({ testedAt: Date.now() } as never)).toBe(true);
  expect(recentBaseline({ testedAt: 0 } as never, Date.now())).toBe(false);
  expect(
    intensityForDraft(
      { blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 600 }] }], why: 'easy' },
      null
    )
  ).toBe('easy');
  expect(
    intensityForDraft(
      { blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 600 }] }], why: 'easy' },
      140
    )
  ).toBeUndefined();

  expect(() => decodeJwtPayload('bad')).toThrow(/Invalid token/);
  expect(claimsFromIdToken(undefined)).toEqual({});
  expect(claimsFromIdToken('bad')).toEqual({});
  const payload = Buffer.from(JSON.stringify({ email: 1, sub: 2 })).toString('base64url');
  expect(claimsFromIdToken(`h.${payload}.s`)).toEqual({ email: undefined, sub: undefined, username: undefined });
  expect(refreshUsernameFromTokens({ accessToken: 'bad', idToken: '' }, 'user')).toBe('user');
  expect(refreshUsernameFromTokens({ username: 'ann', email: 'a@b.c' })).toBe('ann');
  expect(refreshUsernameFromTokens({ email: 'a@b.c' })).toBe('a@b.c');
  expect(refreshUsernameFromTokens({})).toBeNull();
  expect(refreshUsernameFromTokens({ sub: 'sub-1' })).toBe('sub-1');
  expect(parseChatQuestion('not-json')).toBeNull();
  expect(parseChatQuestion(3)).toBeNull();
  expect(parseChatQuestion({ prompt: 1 })).toBeNull();
  expect(parseChatQuestion({ prompt: 'How long?', choices: 'nope' })?.choices).toEqual([]);
  expect(parseChatQuestion({ prompt: 'How long?', choices: [' ', 2, '20 minutes', '20 minutes'] })?.choices).toEqual([
    '20 minutes',
  ]);
  expect(parseChatQuestion({ prompt: 'How long?', choices: { a: 1 } })?.choices).toEqual([]);
  expect(() => parseTodayPick('   ', ['A'])).toThrow(/empty/);
  expect(parseTodayPick('Try B because this session fits today.', ['B']).label).toBe('B');
  expect(parseTodayPick('A: this session fits today well.', ['A']).reason.length).toBeGreaterThan(8);

  const mapped = toConverseMessages([
    { role: 'assistant', text: '', toolCalls: [{ id: '1', name: 'read_goals', input: '{bad' }] },
    { role: 'assistant', text: '' },
    { role: 'tool', toolCallId: '1', name: 'read_goals', result: ['x'] },
  ]);
  expect(mapped[0]?.role).toBe('assistant');
  expect(mapped[1]?.role).toBe('user');

  delete process.env.AI_FAKE_MODEL;
  delete process.env.BEDROCK_ROLE_ARN;
  await expect(checkBedrockIdentity()).resolves.toEqual({ ok: false, arn: null });
});
