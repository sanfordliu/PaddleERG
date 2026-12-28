import { parseChatQuestion } from '../chatQuestion';
import { isDegenerateText, visibleText } from '../coaching';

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

test('repetitive corrupted replies are detected across languages', () => {
  const garbled = 'I…….”\n\n' + Array.from({ length: 20 }, (_, i) => (i % 2 ? 'Суди…….”' : '…….”')).join('\n\n');
  expect(isDegenerateText(garbled)).toBe(true);
  expect(isDegenerateText('Суди…….”'.repeat(20))).toBe(true);
  expect(isDegenerateText('Here is your plan.\n\n' + Array.from({ length: 10 }, (_, i) => `Week ${i + 1}: easy paddling`).join('\n'))).toBe(false);
  expect(isDegenerateText('Вот ваш план тренировок. Каждая тренировка длится 20 минут.')).toBe(false);
  expect(isDegenerateText('Your workout:\n' + Array.from({ length: 8 }, () => 'Rest').join('\n') + '\nFinish with an easy cool-down.')).toBe(false);
});
