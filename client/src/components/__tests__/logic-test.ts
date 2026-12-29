import { assistantReplyText } from '@/src/components/coach/replyText';
import { assistantReplyWaiting } from '@/src/components/coach/waiting';
import { useFinishNotice, setFinishNotice } from '@/src/workouts/finishNotice';
import { FREE_PADDLE_NAME } from '@/src/workouts/freePaddle';
import { useSafetyGate } from '@/src/safety/gate';

jest.mock('@/src/safety/safety', () => ({
  isSafetyAcknowledged: jest.fn(),
  acknowledgeSafety: jest.fn(async () => undefined),
}));

const safety = jest.requireMock('@/src/safety/safety') as {
  isSafetyAcknowledged: jest.Mock;
  acknowledgeSafety: jest.Mock;
};

describe('non-UI helpers', () => {
  test('coach reply text and waiting state', () => {
    expect(assistantReplyText({ text: '  Hello  ' })).toBe('Hello');
    expect(assistantReplyText({ text: '' })).toBe('Done.');
    expect(assistantReplyText({ text: '', question: { prompt: 'How far?' } })).toBe('How far?');
    expect(assistantReplyText({ text: 'How far?', question: { prompt: 'How far?' } })).toBe('How far?');
    expect(assistantReplyText({ text: 'Saved.', question: { prompt: 'How far?' } })).toBe(
      'Saved.\nHow far?'
    );
    expect(assistantReplyWaiting({ role: 'user', status: { type: 'running' } })).toBe(false);
    expect(
      assistantReplyWaiting({
        role: 'assistant',
        status: { type: 'running' },
        content: [{ type: 'text', text: 'Hi' }],
      })
    ).toBe(false);
    expect(assistantReplyWaiting({ role: 'assistant', status: { type: 'running' }, content: [] })).toBe(
      true
    );
  });

  test('finish notice and free paddle name', () => {
    setFinishNotice('Saved');
    expect(useFinishNotice.getState().text).toBe('Saved');
    useFinishNotice.getState().setText(null);
    expect(FREE_PADDLE_NAME).toBe('Free paddle');
  });

  test('safety gate waits for the notice', async () => {
    safety.isSafetyAcknowledged.mockResolvedValue(false);
    const start = jest.fn();
    await useSafetyGate.getState().requestStart(start);
    expect(useSafetyGate.getState().visible).toBe(true);
    expect(start).not.toHaveBeenCalled();
    await useSafetyGate.getState().confirm();
    expect(start).toHaveBeenCalled();

    useSafetyGate.getState().cancel();
    safety.isSafetyAcknowledged.mockResolvedValue(true);
    const again = jest.fn();
    await useSafetyGate.getState().requestStart(again);
    expect(again).toHaveBeenCalled();

    const testStart = jest.fn();
    await useSafetyGate.getState().requestStart(testStart, 'standard');
    expect(useSafetyGate.getState().test).toBe('standard');
    useSafetyGate.getState().cancel();
    expect(testStart).not.toHaveBeenCalled();
  });
});
