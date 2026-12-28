import { convertAiDraft, workoutTotals, type AiEffort } from '@paddleerg/shared';
import { fitWorkoutToTime } from '../fitDuration';

function fit(
  blocks: { repeat: number; steps: [AiEffort, number][] }[],
  targetMinutes: number
) {
  const draft = {
    blocks: blocks.map((block) => ({
      repeat: block.repeat,
      steps: block.steps.map(([effort, minutes]) => ({
        effort,
        endsBy: 'time' as const,
        amount: Math.round(minutes * 60),
      })),
    })),
    why: 'Build endurance.',
  };
  const converted = convertAiDraft(draft, { id: 'workoutcheck1', thresholdPaceSecondsPer500m: null });
  if (!converted.ok) throw new Error('Invalid workout');
  return fitWorkoutToTime(converted.draft, converted.workout, Math.round(targetMinutes * 60), null);
}

test('small duration corrections extend the main set and preserve warm-up and cool-down', () => {
  const result = fit(
    [{ repeat: 1, steps: [['easy', 5], ['steady', 18], ['easy', 5]] }],
    30
  );
  expect(result?.draft.blocks[0].steps.map((step) => [step.effort, step.amount])).toEqual([
    ['easy', 300],
    ['steady', 1200],
    ['easy', 300],
  ]);
});

test.each([15, 20, 40, 60])('a substantially different workout is returned to the coach (%i minutes)', (minutes) => {
  expect(fit([{ repeat: 1, steps: [['easy', 3], ['steady', minutes - 6], ['easy', 3]] }], 30)).toBeNull();
});

test('small corrections preserve interval efforts and reach the exact available time', () => {
  const workouts: { repeat: number; steps: [AiEffort, number][] }[][] = [
    [
      { repeat: 1, steps: [['easy', 5]] },
      { repeat: 5, steps: [['hard', 2], ['easy', 2]] },
      { repeat: 1, steps: [['easy', 4]] },
    ],
    [{ repeat: 7, steps: [['steady', 3], ['easy', 1]] }],
    [{ repeat: 1, steps: [['easy', 29]] }],
    [{ repeat: 1, steps: [['easy', 5], ['hard', 1], ['easy', 5]] }],
  ];
  for (const blocks of workouts) {
    const base = blocks.reduce(
      (sum, block) => sum + block.repeat * block.steps.reduce((inner, [, minutes]) => inner + minutes, 0),
      0
    );
    for (const change of [-1, -0.25, 0, 1 / 60, 0.5, 1]) {
      const result = fit(blocks, base + change);
      expect(result).not.toBeNull();
      expect(workoutTotals(result!.workout).seconds).toBe(Math.round((base + change) * 60));
      const before = new Set(blocks.flatMap((block) => block.steps.map(([effort]) => effort)));
      const after = new Set(result!.draft.blocks.flatMap((block) => block.steps.map((step) => step.effort)));
      expect(after).toEqual(before);
    }
  }
});
