import { baselineWorkout, isBaselineTest } from '@paddleerg/shared';
import type { PlanSession } from '@/src/account/plan';
import { planSessionLines } from '@/src/workouts/planSessionLines';

const interval: PlanSession = {
  id: 's2',
  name: '5:00, 18:00, 7:00',
  draft: { blocks: [], why: 'Easy.' },
  workout: {
    version: 1,
    id: 's2',
    name: '5:00, 18:00, 7:00',
    skipLastRest: true,
    blocks: [
      { repeat: 1, steps: [{ kind: 'paddle', end: { type: 'time', seconds: 300 }, target: null }] },
      { repeat: 1, steps: [{ kind: 'paddle', end: { type: 'time', seconds: 1080 }, target: null }] },
      { repeat: 1, steps: [{ kind: 'paddle', end: { type: 'time', seconds: 420 }, target: null }] },
    ],
    coaching: {
      sport: 'Kayaking',
      efforts: ['easy', 'steady', 'easy'],
    },
  },
};

const baselineWorkoutValue = baselineWorkout('s1', 'standard', 'Kayaking', false, 30 * 60);
const baseline: PlanSession = {
  id: 's1',
  name: baselineWorkoutValue.name,
  draft: { blocks: [], why: 'Test.' },
  workout: baselineWorkoutValue,
};

test('plan tiles keep the step summary and total', () => {
  expect(planSessionLines(interval)).toEqual(['5:00, then 18:00, then 7:00', '30:00 total']);
  expect(planSessionLines(interval).some((line) => /effort|Targets|baseline/i.test(line))).toBe(false);
});

test('a baseline tile keeps the test summary and total', () => {
  expect(isBaselineTest(baseline.workout)).toBe(true);
  expect(planSessionLines(baseline)).toEqual([
    'Warm-up, 4-minute best effort, cool-down',
    '30:00 total',
  ]);
});
