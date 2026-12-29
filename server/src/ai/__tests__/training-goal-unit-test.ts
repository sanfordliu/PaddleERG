import { parseTrainingGoal } from '../coaching';

const schedule = {
  availableMinutes: 20,
  daysPerWeek: 2,
  weeks: 8,
  trainingPlan: 'Weeks 1-4: aerobic base.\nWeeks 5-8: race preparation.',
};

test('a one-line goal stays one line and the training plan is kept', () => {
  expect(
    parseTrainingGoal({
      ...schedule,
      goal: 'Paddle 500 m in 2:00 or less within 8 weeks.',
    })
  ).toMatchObject({
    goal: 'Paddle 500 m in 2:00 or less within 8 weeks.',
    trainingPlan: schedule.trainingPlan,
  });
});

test('an older four-part goal keeps the objective as the goal and moves coaching notes into the plan', () => {
  const parsed = parseTrainingGoal({
    ...schedule,
    goal: {
      objective: 'Paddle 500 m in two minutes within eight weeks.',
      fitness: 'Build aerobic endurance.',
      technique: 'Start with a clean catch.',
      progress: 'Compare retests with the baseline.',
    },
  });
  expect(parsed.goal).toBe('Paddle 500 m in two minutes within eight weeks.');
  expect(parsed.trainingPlan).toContain('Fitness: Build aerobic endurance.');
  expect(parsed.trainingPlan).toContain('Technique and pacing: Start with a clean catch.');
  expect(parsed.trainingPlan).toContain('Progress: Compare retests with the baseline.');
  expect(parsed.trainingPlan).toContain(schedule.trainingPlan);
});
