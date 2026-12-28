import {
  AI_WORKOUT_LIMITS,
  aiDraftName,
  aiWorkoutName,
  convertAiDraft,
  draftIntensity,
  midBandPace,
  parseAiDraft,
  workoutMatchesDraft,
  type AiWorkoutDraft,
} from '../aiWorkout';
import { checkLoadLimits } from '../loadLimits';
import { parseWorkout, workoutTotals } from '../format';

const example: AiWorkoutDraft = {
  blocks: [
    { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 480 }] },
    {
      repeat: 4,
      steps: [
        { effort: 'threshold', endsBy: 'distance', amount: 500 },
        { effort: 'rest', endsBy: 'time', amount: 90 },
      ],
    },
    { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 300 }] },
  ],
  why: 'Builds the pace you need for your 5 km goal.',
};

const THRESHOLD = 150;

test('the example draft becomes 8 minutes easy, 4 x 500 m, then 5 minutes easy', () => {
  const result = convertAiDraft(example, { id: 'ai-example-1', thresholdPaceSecondsPer500m: THRESHOLD });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(parseWorkout(result.workout)).toEqual({ ok: true, workout: result.workout });
  expect(result.workout.skipLastRest).toBe(true);
  expect(result.workout.blocks[0].steps[0].target).toEqual({
    type: 'pace',
    secondsPer500m: midBandPace('easy', THRESHOLD),
  });
  expect(result.workout.blocks[1].repeat).toBe(4);
  expect(result.workout.blocks[1].steps[0].end).toEqual({ type: 'distance', meters: 500 });
  expect(result.workout.blocks[1].steps[0].target).toEqual({
    type: 'pace',
    secondsPer500m: midBandPace('threshold', THRESHOLD),
  });
  expect(result.workout.blocks[1].steps[1]).toEqual({
    kind: 'rest',
    end: { type: 'time', seconds: 90 },
    target: null,
  });
  expect(result.workout.name).toMatch(/500 m/);
  expect(result.workout.name).not.toMatch(/5 km goal/);
  const totals = workoutTotals(result.workout);
  expect(totals.seconds).not.toBeNull();
  expect(totals.seconds!).toBeLessThanOrEqual(AI_WORKOUT_LIMITS.seconds);
});

test('without pace bands the steps have no target and the name has no pace', () => {
  const timed: AiWorkoutDraft = {
    blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 1200 }] }],
    why: 'Easy aerobic work.',
  };
  const result = convertAiDraft(timed, { id: 'ai-noband-1' });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.workout.blocks[0].steps[0].target).toBeNull();
  expect(result.workout.name).toBe('Easy recovery · 20 min easy');
  expect(draftIntensity(timed)).toBe('easy');
});

test('mid-band pace is the middle of each band', () => {
  expect(midBandPace('easy', 150)).toBe(Math.round(150 / 0.85));
  expect(midBandPace('steady', 150)).toBe(Math.round(150 / 0.93));
  expect(midBandPace('threshold', 150)).toBe(Math.round(150 / 0.99));
  expect(midBandPace('hard', 150)).toBe(Math.round(150 / 1.06));
  expect(midBandPace('easy', null)).toBeNull();
});

test('size limits reject too many blocks, steps, repeats and hours', () => {
  const manyBlocks = {
    why: 'Too many.',
    blocks: Array.from({ length: 51 }, () => ({
      repeat: 1,
      steps: [{ effort: 'easy', endsBy: 'time', amount: 60 }],
    })),
  };
  expect(parseAiDraft(manyBlocks).ok).toBe(false);

  const manySteps = {
    why: 'Too many steps.',
    blocks: [
      {
        repeat: 1,
        steps: Array.from({ length: 21 }, () => ({ effort: 'easy', endsBy: 'time', amount: 60 })),
      },
    ],
  };
  expect(parseAiDraft(manySteps).ok).toBe(false);

  expect(
    parseAiDraft({
      why: 'Too many repeats.',
      blocks: [{ repeat: 21, steps: [{ effort: 'easy', endsBy: 'time', amount: 60 }] }],
    }).ok
  ).toBe(false);

  const tooLong = convertAiDraft(
    {
      why: 'Too long.',
      blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 4 * 60 * 60 + 1 }] }],
    },
    { id: 'ai-long-1', thresholdPaceSecondsPer500m: THRESHOLD }
  );
  expect(tooLong.ok).toBe(false);
});

test('strokes, manual ends, nested repeats and model paces are rejected', () => {
  expect(
    parseAiDraft({
      why: 'Strokes.',
      blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'strokes', amount: 20 }] }],
    }).ok
  ).toBe(false);
  expect(
    parseAiDraft({
      why: 'Manual.',
      blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'manual', amount: 1 }] }],
    }).ok
  ).toBe(false);
  expect(
    parseAiDraft({
      why: 'Nested.',
      blocks: [
        {
          repeat: 2,
          steps: [{ effort: 'easy', endsBy: 'time', amount: 60, repeat: 2 }],
        },
      ],
    }).ok
  ).toBe(false);
  expect(
    parseAiDraft({
      why: 'Pace.',
      blocks: [
        {
          repeat: 1,
          steps: [{ effort: 'easy', endsBy: 'time', amount: 60, secondsPer500m: 140 }],
        },
      ],
    }).ok
  ).toBe(false);
  expect(
    parseAiDraft({
      why: 'Rest distance.',
      blocks: [{ repeat: 1, steps: [{ effort: 'rest', endsBy: 'distance', amount: 100 }] }],
    }).ok
  ).toBe(false);
});

test('a converted draft can be checked against load limits', () => {
  const result = convertAiDraft(
    {
      why: 'Easy session.',
      blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 20 * 60 }] }],
    },
    { id: 'ai-easy-20', thresholdPaceSecondsPer500m: THRESHOLD }
  );
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(
    checkLoadLimits(result.workout, {
      now: Date.now(),
      history: [],
      thresholdPaceSecondsPer500m: THRESHOLD,
    }).ok
  ).toBe(true);
});

test('editing the workout breaks the match with the stored draft', () => {
  const result = convertAiDraft(example, { id: 'ai-edit-1', thresholdPaceSecondsPer500m: THRESHOLD });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(workoutMatchesDraft(result.workout, example, THRESHOLD)).toBe(true);
  const edited = {
    ...result.workout,
    blocks: result.workout.blocks.map((block, i) =>
      i === 0 ? { ...block, steps: [{ ...block.steps[0], end: { type: 'time' as const, seconds: 60 } }] } : block
    ),
  };
  expect(workoutMatchesDraft(edited, example, THRESHOLD)).toBe(false);
});

test('code writes the name from paddle steps', () => {
  const result = convertAiDraft(example, { id: 'ai-name-1', thresholdPaceSecondsPer500m: THRESHOLD });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.workout.name).toBe('Threshold intervals · 4 × 500 m threshold');
  expect(aiWorkoutName(result.workout)).toContain('500 m');
  expect(result.workout.name.length).toBeLessThanOrEqual(60);
});

test('mixed workout titles keep the intensities of their main set', () => {
  const mixed: AiWorkoutDraft = {
    title: 'Steady endurance with hard finishes',
    why: 'Build endurance and practise finishing strongly.',
    blocks: [
      { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 300 }] },
      {
        repeat: 1,
        steps: [
          { effort: 'steady', endsBy: 'time', amount: 1110 },
          { effort: 'hard', endsBy: 'time', amount: 30 },
        ],
      },
      { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 300 }] },
    ],
  };
  expect(aiDraftName(mixed)).toBe('Steady endurance with hard finishes');
  expect(aiDraftName({ ...mixed, title: 'Threshold endurance with hard finishes' })).toBe(
    'Endurance with hard finishes'
  );
  expect(aiDraftName({ ...mixed, title: 'Easy endurance with hard finishes' })).toBe(
    'Endurance with hard finishes'
  );
  expect(
    aiDraftName({
      ...mixed,
      title: 'Preparing for a sustained paddling race with consistent technique',
      blocks: [{ repeat: 1, steps: [{ effort: 'steady', endsBy: 'time', amount: 1200 }] }],
    })
  ).toBe('Preparing for a sustained paddling race with… · steady');
});

test('coach titles name the purpose and show the actual intensity', () => {
  expect(aiDraftName({ ...example, title: 'Threshold endurance intervals' })).toBe(
    'Threshold endurance intervals'
  );
  expect(aiDraftName({ ...example, title: 'Sustainable race preparation' })).toBe(
    'Sustainable race preparation · 4 × 500 m threshold'
  );
  expect(aiDraftName({ ...example, title: 'Easy technique' })).toBe(
    'Threshold technique'
  );
  const long = convertAiDraft(
    { ...example, title: 'A very long coaching title describing endurance and technique throughout the whole session' },
    { id: 'ai-name-2', thresholdPaceSecondsPer500m: THRESHOLD }
  );
  expect(long.ok).toBe(true);
  if (long.ok) {
    expect(long.workout.name.length).toBeLessThanOrEqual(60);
    expect(long.workout.name).toContain('threshold');
  }
});
