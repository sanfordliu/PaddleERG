import { convertAiDraft, midBandPace } from '@paddleerg/shared';

test('plan paces use the same mid-band math as other AI workouts', () => {
  const draft = {
    blocks: [{ repeat: 1, steps: [{ effort: 'easy' as const, endsBy: 'time' as const, amount: 1200 }] }],
    why: 'Easy start.',
  };
  const first = convertAiDraft(draft, { id: 'plansession1', thresholdPaceSecondsPer500m: 140 });
  const next = convertAiDraft(draft, { id: 'plansession1', thresholdPaceSecondsPer500m: 130 });
  expect(first.ok && first.workout.blocks[0]?.steps[0]?.target).toEqual({
    type: 'pace',
    secondsPer500m: midBandPace('easy', 140),
  });
  expect(next.ok && next.workout.blocks[0]?.steps[0]?.target).toEqual({
    type: 'pace',
    secondsPer500m: midBandPace('easy', 130),
  });
  expect(midBandPace('easy', 140)).toBe(165);
  expect(midBandPace('steady', 140)).toBe(151);
  expect(midBandPace('threshold', 140)).toBe(141);
  expect(midBandPace('easy', 130)).toBe(153);
  expect(midBandPace('threshold', 130)).toBe(131);
});
