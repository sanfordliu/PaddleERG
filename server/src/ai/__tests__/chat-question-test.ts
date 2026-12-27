import { fallbackQuestion, isVagueChatText, needsClarification, parseChatQuestion } from '../chatQuestion';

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
});
