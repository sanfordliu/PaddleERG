import { convertAiDraft } from '@paddleerg/shared';
import type { PlanState } from '@/src/account/plan';
import { deriveCoachingTargets, goalNumbers, type CoachingTargetInput } from '../coachingTargets';
import { paceBands } from '../trainingBands';

function session(id: string, blocks: unknown[]) {
  const result = convertAiDraft({ blocks, why: '' }, { id, thresholdPaceSecondsPer500m: 140 });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return { id, name: result.workout.name, workout: result.workout, draft: result.draft };
}

const goal = 'Finish a 5 km paddle this summer';
const plan: PlanState = {
  accepted: true,
  goal,
  weeks: 1,
  daysPerWeek: 2,
  nextIndex: 0,
  sessionCount: 2,
  thresholdPaceSecondsPer500m: 140,
  previousThresholdPaceSecondsPer500m: null,
  pacesUpdated: false,
  sessions: [
    session('plansession1', [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 1200 }] }]),
    session('plansession2', [
      { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 300 }] },
      {
        repeat: 4,
        steps: [
          { effort: 'threshold', endsBy: 'distance', amount: 500 },
          { effort: 'rest', endsBy: 'time', amount: 60 },
        ],
      },
    ]),
  ],
  version: 1,
  updatedAt: 1,
};

const input: CoachingTargetInput = {
  goal,
  plan,
  sport: 'StandUpPaddling',
  profile: { birthYear: null, gender: null, fitnessLevel: 'intermediate' },
  threshold: 140,
};

test('uses existing defaults when there is no goal or accepted plan', () => {
  expect(deriveCoachingTargets({ ...input, goal: null, plan: null })).toBeNull();
  expect(deriveCoachingTargets({ ...input, goal: ' ', plan: { ...plan, accepted: false } })).toBeNull();
});

test('follows the next session of an accepted plan', () => {
  const bands = paceBands(140);
  const first = deriveCoachingTargets(input)!;
  expect(first.source).toBe('plan');
  expect(first.session?.number).toBe(1);
  expect(first.targets.pace).toMatchObject({ lo: bands[0].fast, hi: bands[0].slow });
  expect(first.targets.avgPace).toEqual(first.targets.pace);

  const second = deriveCoachingTargets({ ...input, plan: { ...plan, nextIndex: 1 } })!;
  expect(second.session).toMatchObject({ number: 2, effort: 'threshold' });
  expect(second.targets.pace).toMatchObject({ lo: bands[2].fast, hi: bands[2].slow });
  expect(second.targets.spm.lo!).toBeGreaterThan(first.targets.spm.lo!);
  expect(second.targets.power.lo!).toBeGreaterThan(first.targets.power.lo!);
  // Averages include the easy warm-up and exclude rest.
  expect(second.targets.avgPace.lo!).toBeGreaterThan(second.targets.pace.lo!);
  expect(second.targets.avgPower.lo!).toBeLessThan(second.targets.power.lo!);

  const faster = deriveCoachingTargets({ ...input, threshold: 130 })!;
  expect(faster.targets.pace.lo!).toBeLessThan(first.targets.pace.lo!);
});

test('uses the saved goal before a plan, after a plan, and when the goal changes', () => {
  const onlyGoal = deriveCoachingTargets({ ...input, plan: null })!;
  expect(onlyGoal.source).toBe('goal');
  expect(onlyGoal.targets.pace.lo).toBe(paceBands(140)[0].fast);

  const completed = deriveCoachingTargets({ ...input, plan: { ...plan, nextIndex: 2 } })!;
  expect(completed.source).toBe('goal');

  const changed = deriveCoachingTargets({ ...input, goal: 'Improve my sprint speed' })!;
  expect(changed.source).toBe('goal');
  expect(changed.planGoalChanged).toBe(true);
  expect(changed.targets.pace.lo).toBe(paceBands(140)[3].fast);

  const fromPlan = deriveCoachingTargets({ ...input, goal: null })!;
  expect(fromPlan.goal).toBe(goal);
  expect(fromPlan.source).toBe('plan');
});

test('reads numeric targets written in a goal', () => {
  expect(goalNumbers('500 m in 2 mins').pace).toBe(120);
  expect(goalNumbers('Run 2,000 m under 9:20').pace).toBe(140);
  expect(goalNumbers('5 km in 25 minutes').pace).toBe(150);
  expect(goalNumbers('Hold 2:15 /500m at 45 SPM and 120 watts')).toEqual({
    pace: 135,
    spm: 45,
    power: 120,
  });
  expect(goalNumbers('Paddle three times a week for 30 minutes')).toEqual({
    pace: null,
    spm: null,
    power: null,
  });

  const result = deriveCoachingTargets({
    ...input,
    plan: null,
    threshold: null,
    goal: '500 m in 2 mins at 48 spm and 130 W',
  })!;
  expect(result.targets.pace).toMatchObject({ lo: 117, hi: 123 });
  expect(result.targets.spm).toMatchObject({ lo: 44, hi: 52 });
  expect(result.targets.power).toMatchObject({ lo: 114, hi: 146 });
});
