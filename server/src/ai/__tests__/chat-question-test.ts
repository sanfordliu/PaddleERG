import { parseChatQuestion } from '../chatQuestion';
import { visibleText } from '../coaching';

test('question cards keep the model’s choices and allow a typed answer', () => {
  expect(parseChatQuestion({ prompt: 'How long?', choices: ['20 minutes', '40 minutes'] })).toEqual({
    prompt: 'How long?',
    choices: ['20 minutes', '40 minutes'],
    allowFreeform: true,
  });
  expect(parseChatQuestion(JSON.stringify({ prompt: 'What race?', choices: [] }))?.prompt).toBe('What race?');
  expect(parseChatQuestion({ prompt: '' })).toBeNull();
});

test('model reasoning is not shown to the athlete', () => {
  expect(visibleText('<thinking>Calculate the duration.</thinking>Here is your plan.')).toBe('Here is your plan.');
});
