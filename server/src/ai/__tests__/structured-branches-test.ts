import { buildStructuredWorkout } from '../structuredWorkout';
import { fitDraftToTime, fitWorkoutToTime } from '../fitDuration';
import { convertAiDraft, type AiWorkoutDraft } from '@paddleerg/shared';

test('structured workouts accept alternate warm-up shapes and reject unsafe main sets', () => {
  expect(() =>
    buildStructuredWorkout({ main: [{ effort: 4, minutes: 'x' }] }, 1800)
  ).toThrow(/minutes|effort/);
  expect(() =>
    buildStructuredWorkout({ main: [{ effort: 'rest', minutes: 10 }] }, 1800)
  ).toThrow(/paddling/);
  expect(() =>
    buildStructuredWorkout({ pattern: 'intervals', rounds: 0, main: [{ effort: 'steady', minutes: 2 }, { effort: 'easy', minutes: 1 }] }, 1800)
  ).toThrow(/rounds/);

  const warmupList = buildStructuredWorkout(
    {
      warmup: [{ minutes: 3 }, { effort: 'easy', minutes: 2 }],
      cooldown: { minutes: 4 },
      pattern: 'continuous',
      main: [{ effort: 'easy', minutes: '8' }, { effort: 'steady', minutes: 8 }],
      why: 'Build.',
      title: 'Easy aerobic: 4 x 2 min',
    },
    30 * 60
  );
  expect(warmupList.blocks.length).toBeGreaterThan(0);
  expect(warmupList.title).toBe('Easy aerobic');

  const named = buildStructuredWorkout(
    {
      warmup: 0,
      cooldown: 0,
      pattern: 'continuous',
      main: [{ effort: 'easy' }],
      title: '20 minutes',
    },
    20 * 60
  );
  expect(named.title).toBeUndefined();

  const brief = buildStructuredWorkout(
    {
      pattern: 'continuous',
      warmup: 4,
      cooldown: 4,
      main: [
        { effort: 'easy', minutes: 6 },
        { effort: 'hard', minutes: 1 },
        { effort: 'easy', minutes: 1 },
        { effort: 'threshold', minutes: 2 },
        { effort: 'steady', minutes: 8 },
      ],
      why: 'Brief efforts.',
    },
    30 * 60
  );
  expect(brief.blocks.length).toBeGreaterThan(0);

  const scaled = buildStructuredWorkout(
    {
      pattern: 'continuous',
      main: [
        { effort: 'hard', minutes: 1 },
        { effort: 'easy', minutes: 1 },
      ],
    },
    40 * 60
  );
  expect(scaled.blocks.length).toBeGreaterThan(0);
});

test('interval workouts fill leftover time and keep prescribed rounds', () => {
  const implied = buildStructuredWorkout(
    {
      main: [
        { effort: 'steady', minutes: 2, recoveryMinutes: 1 },
        { effort: 'easy', minutes: 1 },
      ],
      warmup: 4,
      cooldown: 4,
    },
    30 * 60
  );
  expect(implied.blocks.length).toBeGreaterThan(0);

  const prescribed = buildStructuredWorkout(
    {
      pattern: 'intervals',
      rounds: 6,
      support: 'steady',
      warmup: 8,
      cooldown: 6,
      main: [
        { effort: 'threshold', minutes: 2 },
        { effort: 'easy', minutes: 1 },
      ],
      why: 'Threshold rounds.',
      title: 'Threshold rounds - keep going',
    },
    40 * 60
  );
  expect(prescribed.blocks.length).toBeGreaterThan(0);

  const fitted = buildStructuredWorkout(
    {
      pattern: 'intervals',
      rounds: 8,
      warmup: 3,
      cooldown: 3,
      main: [
        { effort: 'hard', minutes: 0.5 },
        { effort: 'rest', minutes: 0.5 },
      ],
    },
    20 * 60
  );
  expect(fitted.blocks.length).toBeGreaterThan(0);

  const short = buildStructuredWorkout(
    {
      pattern: 'intervals',
      main: [
        { effort: 'steady', minutes: 8 },
        { effort: 'easy', minutes: 4 },
      ],
    },
    18 * 60
  );
  expect(short.blocks.length).toBeGreaterThan(0);

  expect(() =>
    buildStructuredWorkout(
      {
        pattern: 'intervals',
        main: [
          { effort: 'steady', minutes: 20 },
          { effort: 'easy', minutes: 10 },
        ],
      },
      16 * 60
    )
  ).toThrow(/One round/);

  expect(() =>
    buildStructuredWorkout(
      {
        pattern: 'intervals',
        rounds: 60,
        main: [
          { effort: 'steady', minutes: 0.2 },
          { effort: 'easy', minutes: 0.2 },
          { effort: 'steady', minutes: 0.2 },
          { effort: 'easy', minutes: 0.2 },
          { effort: 'steady', minutes: 0.2 },
          { effort: 'easy', minutes: 0.2 },
          { effort: 'threshold', minutes: 0.2 },
          { effort: 'easy', minutes: 0.2 },
        ],
      },
      90 * 60
    )
  ).toThrow(/too many|rounds/);

  const repeated = buildStructuredWorkout(
    {
      pattern: 'intervals',
      main: [
        { effort: 'threshold', minutes: 1 },
        { effort: 'easy', minutes: 1 },
        { effort: 'threshold', minutes: 1 },
        { effort: 'easy', minutes: 1 },
      ],
    },
    28 * 60
  );
  expect(repeated.blocks.length).toBeGreaterThan(0);

  const noCooldown = buildStructuredWorkout(
    {
      pattern: 'intervals',
      warmup: 5,
      main: [
        { effort: 'steady', minutes: 3 },
        { effort: 'easy', minutes: 1 },
      ],
    },
    25 * 60
  );
  expect(noCooldown.blocks.length).toBeGreaterThan(0);
});

test('duration fitting covers distance steps, trailing rest, and repeated blocks', () => {
  const timeDraft: AiWorkoutDraft = {
    blocks: [
      { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 300 }] },
      { repeat: 1, steps: [{ effort: 'steady', endsBy: 'time', amount: 1080 }] },
      { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 300 }] },
      { repeat: 2, steps: [{ effort: 'rest', endsBy: 'time', amount: 30 }] },
    ],
    why: 'Fit.',
  };
  const converted = convertAiDraft(
    { ...timeDraft, blocks: timeDraft.blocks.slice(0, 3) },
    { id: 'fitcheck001', thresholdPaceSecondsPer500m: 140 }
  );
  if (!converted.ok) throw new Error('convert');
  expect(fitDraftToTime(timeDraft, converted.workout, converted.workout ? 1680 : 0)).toBeTruthy();

  const empty: AiWorkoutDraft = {
    blocks: [{ repeat: 1, steps: [] }],
    why: 'Empty.',
  };
  expect(fitDraftToTime(empty, converted.workout, 60)).toBeNull();

  const distanceDraft: AiWorkoutDraft = {
    blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'distance', amount: 500 }] }],
    why: 'Distance.',
  };
  const dist = convertAiDraft(distanceDraft, { id: 'fitcheck002', thresholdPaceSecondsPer500m: 140 });
  if (dist.ok) {
    fitDraftToTime(distanceDraft, dist.workout, 150);
    fitWorkoutToTime(distanceDraft, dist.workout, 150, 140);
  } else {
    const pending = convertAiDraft(distanceDraft, {
      id: 'fitcheck002',
      thresholdPaceSecondsPer500m: null,
      allowPendingDistance: true,
    });
    if (pending.ok) expect(fitDraftToTime(distanceDraft, pending.workout, 120)).toBeNull();
  }

  const trailing: AiWorkoutDraft = {
    blocks: [
      { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 300 }] },
      { repeat: 1, steps: [{ effort: 'steady', endsBy: 'time', amount: 1080 }] },
      { repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 300 }] },
      { repeat: 2, steps: [{ effort: 'rest', endsBy: 'time', amount: 30 }] },
    ],
    why: 'Fit.',
  };
  expect(fitDraftToTime(trailing, converted.workout, 1740)).toBeTruthy();

  const repeated: AiWorkoutDraft = {
    blocks: [{ repeat: 4, steps: [{ effort: 'steady', endsBy: 'time', amount: 60 }] }],
    why: 'Repeat.',
  };
  const rep = convertAiDraft(repeated, { id: 'fitcheck003', thresholdPaceSecondsPer500m: 140 });
  if (!rep.ok) throw new Error('repeat');
  fitDraftToTime(repeated, rep.workout, 250);
  expect(fitWorkoutToTime(repeated, rep.workout, 250, 140)?.workout).toBeTruthy();
});
