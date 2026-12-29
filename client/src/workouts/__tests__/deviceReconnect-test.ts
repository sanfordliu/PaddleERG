import {
  ERG_START_NOTICE,
  canResumeWorkout,
  showErgReconnect,
  showHrReconnect,
  workoutSessionOpen,
} from '@/src/workouts/deviceReconnect';

describe('device reconnect', () => {
  const strap = { id: 'hr', name: 'Strap' };

  test('the Home notice says a workout cannot start until the erg is connected', () => {
    expect(ERG_START_NOTICE).toBe('A workout cannot start until the erg is connected.');
  });

  test('a live session includes the lead-in and a paused workout', () => {
    expect(workoutSessionOpen('idle', false)).toBe(false);
    expect(workoutSessionOpen('idle', true)).toBe(true);
    expect(workoutSessionOpen('active', false)).toBe(true);
    expect(workoutSessionOpen('paused', false)).toBe(true);
    expect(workoutSessionOpen('finished', false)).toBe(false);
  });

  test('the workout screen offers the erg again when it is not connected', () => {
    expect(showErgReconnect('disconnected', true)).toBe(true);
    expect(showErgReconnect('reconnecting', true)).toBe(true);
    expect(showErgReconnect('connecting', true)).toBe(false);
    expect(showErgReconnect('connected', true)).toBe(false);
    expect(showErgReconnect('disconnected', false)).toBe(false);
  });

  test('the workout screen offers the strap again only after that strap was in use', () => {
    expect(showHrReconnect('reconnecting', strap, true)).toBe(true);
    expect(showHrReconnect('disconnected', strap, true)).toBe(true);
    expect(showHrReconnect('disconnected', null, true)).toBe(false);
    expect(showHrReconnect('connected', strap, true)).toBe(false);
    expect(showHrReconnect('connecting', strap, true)).toBe(false);
    expect(showHrReconnect('reconnecting', strap, false)).toBe(false);
  });

  test('resume needs a connected erg', () => {
    expect(canResumeWorkout('connected')).toBe(true);
    expect(canResumeWorkout('disconnected')).toBe(false);
    expect(canResumeWorkout('reconnecting')).toBe(false);
    expect(canResumeWorkout('connecting')).toBe(false);
  });
});
