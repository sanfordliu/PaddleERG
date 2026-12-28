import { assistantReplyText } from '../replyText';

test('chat history shows the actual clarifying question', () => {
  const question = { prompt: 'How long do you have to reach this goal?' };
  expect(assistantReplyText({ text: question.prompt, question })).toBe(question.prompt);
  expect(assistantReplyText({ text: '', question })).toBe(question.prompt);
  expect(assistantReplyText({ text: 'Thanks for sharing your goal.', question })).toBe(
    'Thanks for sharing your goal.\nHow long do you have to reach this goal?'
  );
  expect(assistantReplyText({ text: 'Here is a workout.', question: null })).toBe('Here is a workout.');
});