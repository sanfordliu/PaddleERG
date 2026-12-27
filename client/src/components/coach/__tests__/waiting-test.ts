import { assistantReplyWaiting } from '../waiting';

describe('assistantReplyWaiting', () => {
  test('is true for an empty running assistant reply', () => {
    expect(
      assistantReplyWaiting({
        role: 'assistant',
        status: { type: 'running' },
        content: [],
      })
    ).toBe(true);
    expect(
      assistantReplyWaiting({
        role: 'assistant',
        status: { type: 'running' },
        content: [{ type: 'text', text: '   ' }],
      })
    ).toBe(true);
  });

  test('is false once the assistant has spoken or the run has ended', () => {
    expect(
      assistantReplyWaiting({
        role: 'assistant',
        status: { type: 'running' },
        content: [{ type: 'text', text: 'Choose the answer that fits?' }],
      })
    ).toBe(false);
    expect(
      assistantReplyWaiting({
        role: 'assistant',
        status: { type: 'complete' },
        content: [],
      })
    ).toBe(false);
    expect(
      assistantReplyWaiting({
        role: 'user',
        status: { type: 'running' },
        content: [{ type: 'text', text: '1 minute easy' }],
      })
    ).toBe(false);
  });
});
