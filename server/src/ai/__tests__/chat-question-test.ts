import {
  fallbackQuestion,
  isVagueChatText,
  needsClarification,
  parseChatQuestion,
  planNeedsClarification,
  workoutNeedsClarification,
} from '../chatQuestion';

test('short or vague chat messages need a clarifying question', () => {
  expect(isVagueChatText('help')).toBe(true);
  expect(isVagueChatText('set a goal')).toBe(true);
  expect(isVagueChatText('Finish a 5 km paddle this summer')).toBe(false);
  expect(needsClarification([{ role: 'user', text: 'help' }])).toBe(true);
  expect(
    needsClarification([
      { role: 'user', text: 'help' },
      { role: 'assistant', text: 'What kind of session do you want?' },
      { role: 'user', text: 'easy' },
    ])
  ).toBe(false);
});

test('question cards keep multiple-choice answers and fall back by intent', () => {
  expect(parseChatQuestion({ prompt: 'How long?', choices: ['20 minutes', '40 minutes'] })).toEqual({
    prompt: 'How long?',
    choices: ['20 minutes', '40 minutes'],
    allowFreeform: false,
  });
  expect(parseChatQuestion({ prompt: 'What race?', choices: [] })?.allowFreeform).toBe(true);
  expect(fallbackQuestion('goal').choices.length).toBeGreaterThan(1);
  expect(fallbackQuestion('workout').prompt).toMatch(/session/i);
  expect(fallbackQuestion('workout', [{ role: 'user', text: 'Intervals: five rounds of two minutes' }]).prompt).toMatch(
    /rest/i
  );
  expect(fallbackQuestion('plan', [{ role: 'user', text: '500 m in 2 mins' }]).prompt).toMatch(/How long/);
});

test('a plan goal without a timeframe or weekly frequency still needs a question', () => {
  expect(planNeedsClarification([{ role: 'user', text: '500 m in 2 mins' }])).toBe(true);
  expect(
    planNeedsClarification([{ role: 'user', text: 'I want to paddle 500 meters in 2 minutes.' }])
  ).toBe(true);
  expect(
    planNeedsClarification([
      { role: 'user', text: '500 m in 2 mins' },
      { role: 'assistant', text: 'How long do you have to reach this goal?' },
      { role: 'user', text: 'About 8 weeks' },
    ])
  ).toBe(true);
  expect(
    planNeedsClarification([
      { role: 'user', text: '500 m in 2 mins' },
      { role: 'user', text: 'About 8 weeks' },
      { role: 'user', text: 'Three times a week' },
    ])
  ).toBe(false);
});

test('interval workouts need a rest length before a workout is proposed', () => {
  expect(workoutNeedsClarification([{ role: 'user', text: 'Intervals: five rounds of two minutes' }])).toBe(true);
  expect(
    workoutNeedsClarification([
      { role: 'user', text: 'Intervals: five rounds of two minutes' },
      { role: 'assistant', text: 'How long should the rest be between rounds?' },
      { role: 'user', text: '1 minute easy' },
    ])
  ).toBe(false);
  expect(workoutNeedsClarification([{ role: 'user', text: 'An easy 20 minute paddle' }])).toBe(false);
});
