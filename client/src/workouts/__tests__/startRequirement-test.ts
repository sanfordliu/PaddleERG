import { BUILT_IN_WORKOUTS } from '@paddleerg/shared';
import { meters, paddle, rest, seconds, strokes, workout } from '@/src/workouts/core/__tests__/fixtures';
import {
  startBlock,
  startNotice,
  workoutNeedsErg,
  workoutNeedsHr,
} from '@/src/workouts/startRequirement';

describe('start requirements', () => {
  test('time, manual, and free paddle can start with no erg', () => {
    expect(workoutNeedsErg(null)).toBe(false);
    expect(
      workoutNeedsErg(workout([{ repeat: 1, steps: [paddle(seconds(60))] }]))
    ).toBe(false);
    expect(
      workoutNeedsErg(workout([{ repeat: 1, steps: [paddle({ type: 'manual' })] }]))
    ).toBe(false);
  });

  test('a distance or stroke step needs the erg, including a mixed workout', () => {
    expect(
      workoutNeedsErg(workout([{ repeat: 1, steps: [paddle(meters(500))] }]))
    ).toBe(true);
    expect(
      workoutNeedsErg(workout([{ repeat: 1, steps: [paddle(strokes(20))] }]))
    ).toBe(true);
    expect(
      workoutNeedsErg(
        workout([{ repeat: 1, steps: [paddle(seconds(60)), paddle(meters(200))] }])
      )
    ).toBe(true);
    expect(
      workoutNeedsErg(
        workout([{ repeat: 2, steps: [paddle(seconds(60)), rest(meters(50))] }])
      )
    ).toBe(true);
  });

  test('a skipped trailing rest does not decide whether the erg is needed', () => {
    expect(
      workoutNeedsErg(
        workout([{ repeat: 1, steps: [paddle(seconds(60)), rest(meters(50))] }], true)
      )
    ).toBe(false);
    expect(
      workoutNeedsErg(
        workout([{ repeat: 1, steps: [paddle(seconds(60)), rest(meters(50))] }], false)
      )
    ).toBe(true);
  });

  test('built-in time workouts do not need the erg, and 4 × 500 m does', () => {
    for (const { workout: builtIn } of BUILT_IN_WORKOUTS) {
      expect(workoutNeedsErg(builtIn)).toBe(builtIn.id === 'builtin-4x500');
      expect(workoutNeedsHr(builtIn)).toBe(false);
    }
    expect(workoutNeedsHr(null)).toBe(false);
  });

  test('an open session blocks start, and a missing erg wins over a missing strap', () => {
    expect(
      startBlock({
        sessionBlocked: true,
        needsErg: true,
        needsHr: true,
        ergConnected: false,
        hrConnected: false,
      })
    ).toBe('session');
    expect(
      startBlock({
        sessionBlocked: false,
        needsErg: true,
        needsHr: true,
        ergConnected: false,
        hrConnected: false,
      })
    ).toBe('erg');
    expect(
      startBlock({
        sessionBlocked: false,
        needsErg: false,
        needsHr: true,
        ergConnected: false,
        hrConnected: false,
      })
    ).toBe('hr');
    expect(
      startBlock({
        sessionBlocked: false,
        needsErg: true,
        needsHr: false,
        ergConnected: true,
        hrConnected: false,
      })
    ).toBeNull();
  });

  test('the tile notice names the missing device', () => {
    expect(startNotice('erg')).toBe('ERG required');
    expect(startNotice('hr')).toBe('HR required');
    expect(startNotice('session')).toBeUndefined();
    expect(startNotice(null)).toBeUndefined();
  });
});
