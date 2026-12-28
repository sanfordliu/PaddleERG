import { convertAiDraft, type AiWorkoutDraft } from '@paddleerg/shared';
import { buildStructuredWorkout } from '../structuredWorkout';
import {
  decode,
  missingOverviewPhases,
  proposePlan,
  resolvePhaseStarts,
  workoutCoachingIssues,
} from '../coaching';
import { writeProposedPlan } from '../plan';

jest.mock('../plan', () => ({
  ...jest.requireActual('../plan'),
  writeProposedPlan: jest.fn(async (_user: string, input: unknown) => input),
}));

const seconds = (draft: AiWorkoutDraft) =>
  draft.blocks.reduce(
    (sum, block) => sum + block.repeat * block.steps.reduce((total, step) => total + step.amount, 0),
    0
  );

const intervals = {
  title: 'Threshold endurance intervals',
  warmup: 6,
  pattern: 'intervals',
  main: [
    { effort: 'threshold', minutes: 4 },
    { effort: 'easy', minutes: 2 },
  ],
  rounds: 3,
  support: 'steady',
  cooldown: 4,
  why: 'Controlled threshold efforts raise sustainable pace.',
};

test('structured workouts fill the available time and keep the coach title', () => {
  for (const minutes of [20, 25, 30, 40, 45, 60, 90]) {
    for (const workout of [
      intervals,
      { ...intervals, rounds: undefined },
      { ...intervals, rounds: 4 },
      { ...intervals, rounds: 8 },
      {
        title: 'Steady endurance',
        warmup: 5,
        pattern: 'continuous',
        main: [{ effort: 'steady' }],
        cooldown: 5,
        why: 'Builds endurance.',
      },
      {
        title: 'Steady endurance with hard finishes',
        warmup: 5,
        pattern: 'continuous',
        main: [
          { effort: 'steady', minutes: 20 },
          { effort: 'hard', minutes: 0.5 },
          { effort: 'easy', minutes: 0.5 },
          { effort: 'hard', minutes: 0.5 },
        ],
        cooldown: 5,
        why: 'Builds endurance and practices finishing.',
      },
    ]) {
      const draft = buildStructuredWorkout(workout, minutes * 60);
      expect(seconds(draft)).toBe(minutes * 60);
      expect(draft.title).toBe(workout.title);
      expect(convertAiDraft(draft, { id: 'structured1' }).ok).toBe(true);
    }
  }
});

test('limited intervals are followed by the supporting aerobic work', () => {
  const draft = buildStructuredWorkout({ ...intervals, rounds: 2 }, 30 * 60);
  const flat = draft.blocks.flatMap((block) =>
    Array.from({ length: block.repeat }, () => block.steps).flat()
  );
  expect(flat.filter((step) => step.effort === 'threshold')).toHaveLength(2);
  expect(flat.some((step) => step.effort === 'steady')).toBe(true);
});

test('prescribed rounds are preserved when they slightly exceed the main set', () => {
  const draft = buildStructuredWorkout({ ...intervals, rounds: 4 }, 30 * 60);
  const threshold = draft.blocks.reduce(
    (sum, block) => sum + block.repeat * block.steps.filter((step) => step.effort === 'threshold').length,
    0
  );
  expect(threshold).toBe(4);
  expect(seconds(draft)).toBe(1800);
});

test('mixed continuous workouts preserve brief hard efforts', () => {
  const draft = buildStructuredWorkout(
    {
      title: 'Steady endurance with hard finishes',
      warmup: 5,
      pattern: 'continuous',
      main: [
        { effort: 'steady', minutes: 20 },
        { effort: 'hard', minutes: 0.5 },
        { effort: 'easy', minutes: 0.5 },
        { effort: 'hard', minutes: 0.5 },
      ],
      cooldown: 5,
      why: 'Builds endurance.',
    },
    1800
  );
  const flat = draft.blocks.flatMap((block) => block.steps);
  expect(flat.filter((step) => step.effort === 'hard').map((step) => step.amount)).toEqual([30, 30]);
});

test('phase starts cover the whole plan and reject overlapping phases', () => {
  expect(
    resolvePhaseStarts(
      [
        { startWeek: 1, workouts: [] },
        { startWeek: 17, workouts: [] },
        { startWeek: 37, workouts: [] },
      ],
      52
    )
  ).toEqual([
    { weeks: 16, workouts: [] },
    { weeks: 20, workouts: [] },
    { weeks: 16, workouts: [] },
  ]);
  expect(() => resolvePhaseStarts([{ startWeek: 2, workouts: [] }], 52)).toThrow();
  expect(() =>
    resolvePhaseStarts(
      [
        { startWeek: 1, workouts: [] },
        { startWeek: 1, workouts: [] },
      ],
      52
    )
  ).toThrow();
});

test('completed phase lists recover mismatched closing brackets', () => {
  const phases = [
    { startWeek: 1, workouts: [{ title: 'Easy [technique]', why: 'Relax.' }] },
    { startWeek: 5, workouts: [{ title: 'Steady endurance', why: 'Build endurance.' }] },
  ];
  const json = JSON.stringify(phases);
  // The final phase is left open and the list receives an extra closing bracket.
  const malformed = json.slice(0, -2) + ']]';
  expect(decode(malformed)).toEqual(phases);
  expect(typeof decode('[{"startWeek":1,"workouts":[{"title":"unfinished')).toBe('string');
});

test('planned workouts progress and alternate across weeks', async () => {
  const easy = {
    title: 'Easy technique',
    warmup: 5,
    pattern: 'continuous',
    main: [{ effort: 'easy' }],
    cooldown: 5,
    why: 'Practices relaxed technique.',
    alternate: {
      title: 'Steady aerobic technique',
      main: [{ effort: 'steady' }],
      why: 'Practices technique at a steady effort.',
    },
  };
  const result = (await proposePlan(
    'user',
    {
      goal: 'Improve endurance.',
      trainingPlan: 'Build gradually.',
      daysPerWeek: 2,
      availableMinutes: 30,
      phases: resolvePhaseStarts(
        [{ startWeek: 1, workouts: [{ ...intervals, rounds: 1, progressTo: { rounds: 3 } }, easy] }],
        6
      ),
    },
    null
  )) as unknown as { sessions: { draft: AiWorkoutDraft }[] };
  expect(writeProposedPlan).toHaveBeenCalled();
  expect(result.sessions).toHaveLength(12);
  const counts = result.sessions
    .filter((_, index) => index % 2 === 0)
    .map(({ draft }) =>
      draft.blocks.reduce(
        (sum, block) =>
          sum + block.repeat * block.steps.filter((step) => step.effort === 'threshold').length,
        0
      )
    );
  expect(counts[0]).toBe(1);
  expect(counts[counts.length - 1]).toBe(3);
  expect(result.sessions[1].draft.title).toBe('Easy technique');
  expect(result.sessions[3].draft.title).toBe('Steady aerobic technique');
  for (const session of result.sessions) expect(seconds(session.draft)).toBe(1800);
});
test('feedback identifies omitted later phases and workouts that duplicate app tests', () => {
  const overview = 'Weeks 1-12: Base.\nWeeks 13-36: Build.\nWeeks 37-52: Specific preparation.';
  expect(missingOverviewPhases(overview, [{ startWeek: 1 }, { startWeek: 13 }], 52)).toEqual([37]);
  expect(
    missingOverviewPhases(overview, [{ startWeek: 1 }, { startWeek: 13 }, { startWeek: 37 }], 52)
  ).toEqual([]);
  expect(
    workoutCoachingIssues([
      {
        startWeek: 1,
        workouts: [
          { title: 'Baseline test', pattern: 'continuous', main: [{ effort: 'hard', minutes: 4 }] },
          intervals,
        ],
      },
    ])
  ).toHaveLength(2);
});
