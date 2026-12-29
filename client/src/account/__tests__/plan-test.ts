import { usePlanFollow } from '../planFollow';
import {
  laterPlanSessions,
  nextPlanSession,
  oneLineGoal,
  planSessionPace,
  previousPlanWorkout,
  type PlanState,
} from '../plan';

const workout = {
  version: 1 as const,
  id: 'plansession1',
  name: '20:00 at 2:45',
  skipLastRest: true,
  blocks: [{ repeat: 1, steps: [{ kind: 'paddle' as const, end: { type: 'time' as const, seconds: 1200 }, target: { type: 'pace' as const, secondsPer500m: 165 } }] }],
};

const plan: PlanState = {
  accepted: true,
  goal: '500 m in 2:00',
  weeks: 8,
  daysPerWeek: 3,
  nextIndex: 0,
  sessionCount: 1,
  thresholdPaceSecondsPer500m: 140,
  previousThresholdPaceSecondsPer500m: null,
  pacesUpdated: false,
  sessions: [{ id: 'plansession1', name: workout.name, workout, draft: { blocks: [], why: 'Easy.' } }],
  version: 1,
  updatedAt: 1,
};

test('the next plan session is the one at nextIndex', () => {
  expect(nextPlanSession(plan)?.id).toBe('plansession1');
  expect(nextPlanSession({ ...plan, nextIndex: 1 })).toBeNull();
  expect(nextPlanSession({ ...plan, accepted: false })).toBeNull();
});

test('Home shows a one-line goal without rewriting a longer saved goal', () => {
  expect(oneLineGoal('Paddle 500 m in 2:00 or less within 8 weeks.')).toBe(
    'Paddle 500 m in 2:00 or less within 8 weeks.'
  );
  expect(oneLineGoal('Paddle 2.5 km this summer')).toBe('Paddle 2.5 km this summer');
  expect(
    oneLineGoal(
      [
        'Target: Paddle 500m on the PaddleERG in 2 minutes or less within 8 weeks',
        'Fitness: You need aerobic endurance.',
        'Technique and pacing: Start connected.',
        'Progress: Checkpoints at 4 weeks and 8 weeks.',
      ].join('\n\n')
    )
  ).toBe('Paddle 500m on the PaddleERG in 2 minutes or less within 8 weeks');
  expect(
    oneLineGoal(
      'Achieve a 500m distance on the PaddleERG in 2 minutes. Develop aerobic capacity over 12 weeks, with checkpoints at 4 weeks and 8 weeks.'
    )
  ).toBe('Achieve a 500m distance on the PaddleERG in 2 minutes.');
  expect(oneLineGoal('')).toBe('');
});

test('later plan sessions follow the next workout', () => {
  const second = { ...plan.sessions[0], id: 'plansession2', name: 'Steady 20:00' };
  const third = { ...plan.sessions[0], id: 'plansession3', name: '4 × 2:00' };
  const longer = { ...plan, sessionCount: 3, sessions: [...plan.sessions, second, third] };
  expect(laterPlanSessions(longer).map((session) => session.id)).toEqual(['plansession2', 'plansession3']);
  expect(planSessionPace(workout)).toBe(165);
  expect(
    planSessionPace({
      ...workout,
      blocks: [{ repeat: 1, steps: [{ kind: 'paddle', end: { type: 'time', seconds: 600 }, target: null }] }],
    })
  ).toBeNull();
  expect(previousPlanWorkout(plan.sessions[0], 150)).toBeNull();
});

test('plan follow remembers the session that was started', () => {
  usePlanFollow.getState().setSessionId('plansession1');
  expect(usePlanFollow.getState().sessionId).toBe('plansession1');
  usePlanFollow.getState().setSessionId(null);
  expect(usePlanFollow.getState().sessionId).toBeNull();
});
