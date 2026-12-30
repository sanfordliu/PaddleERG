import { currentActivePlan, type PlanState } from '../plan';

const plan = (version: number, sport?: PlanState['sport']): PlanState => ({
  accepted: true,
  goal: 'Paddle 5 km',
  weeks: 4,
  daysPerWeek: 2,
  nextIndex: 0,
  sessionCount: 1,
  thresholdPaceSecondsPer500m: 140,
  previousThresholdPaceSecondsPer500m: null,
  pacesUpdated: false,
  sessions: [],
  version,
  updatedAt: 1,
  sport,
});

test('the newer cached plan wins when it has a sport or the live plan does', () => {
  const live = plan(1, 'Kayaking');
  const cached = plan(2, 'Kayaking');
  expect(currentActivePlan(live, cached)).toBe(cached);
  expect(currentActivePlan(plan(3, 'Kayaking'), cached)).toEqual(plan(3, 'Kayaking'));
});

test('a cache without a sport does not replace the live plan', () => {
  const live = plan(1);
  expect(currentActivePlan(live, plan(4))).toBe(live);
});
