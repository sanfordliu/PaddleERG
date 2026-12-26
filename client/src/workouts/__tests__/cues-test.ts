import { endStep, startRun } from '@/src/workouts/core/engine';
import { paddle, rest, seconds, workout } from '@/src/workouts/core/__tests__/fixtures';
import { cueFor } from '@/src/workouts/cues';

const first = startRun(
  workout([{ repeat: 2, steps: [paddle(seconds(10)), rest(seconds(5))] }]),
  { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 }
);
const second = endStep(first, 0);
const third = endStep(second, 1);
const done = endStep(third, 2);

const idle = { phase: 'idle', leadIn: null, intervalRun: null, countdown: null } as const;
const active = (intervalRun: typeof first, countdown: number | null = null) =>
  ({ phase: 'active', leadIn: null, intervalRun, countdown }) as const;
const leadIn = (secondsLeft: number) => ({ ...idle, leadIn: { secondsLeft } });

test('beeps through the lead-in and marks the start', () => {
  expect(cueFor(leadIn(3), idle)).toBe('countdown');
  expect(cueFor(leadIn(3), leadIn(3))).toBeNull();
  expect(cueFor(leadIn(2), leadIn(3))).toBe('countdown');
  expect(cueFor(active(first), leadIn(1))).toBe('paddle');
});

test('counts down, then sounds different for rest, paddle and the end', () => {
  expect(cueFor(active(first, 3), active(first))).toBe('countdown');
  expect(cueFor(active(first, 3), active(first, 3))).toBeNull();
  expect(cueFor(active(second), active(first, 1))).toBe('rest');
  expect(cueFor(active(third), active(second, 1))).toBe('paddle');
  expect(cueFor({ ...active(done), phase: 'finished' }, active(third, 1))).toBe('finish');
});

test('stays silent when free paddling, cancelling, or loading a saved session', () => {
  expect(cueFor({ ...idle, phase: 'active' }, idle)).toBeNull();
  expect(cueFor(idle, leadIn(2))).toBeNull();
  expect(cueFor(active(second), idle)).toBeNull();
});
