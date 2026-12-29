import {
  coachingTools,
  conversionError,
  decode,
  draftForModel,
  isDegenerateText,
  minutes,
  missingOverviewPhases,
  normalizeDraft,
  parseTrainingGoal,
  parseTrainingRevision,
  planForModel,
  planSummary,
  proposePlan,
  record,
  resolvePhaseStarts,
  safeContext,
  trainingWorkoutTools,
  visibleText,
  workoutCoachingIssues,
  workoutInput,
} from '../coaching';
import { writeProposedPlan, type PlanView } from '../plan';
import { convertAiDraft } from '@paddleerg/shared';

jest.mock('../plan', () => ({
  ...jest.requireActual('../plan'),
  writeProposedPlan: jest.fn(async (_user: string, input: unknown) => input),
}));

const goal = {
  goal: 'Build a steady training habit.',
  trainingPlan: 'Easy and steady paddling.',
  daysPerWeek: 2,
  availableMinutes: 30,
  weeks: 4,
};

function planView(over: Partial<PlanView> = {}): PlanView {
  const draft = {
    blocks: [{ repeat: 2, steps: [{ effort: 'steady' as const, endsBy: 'time' as const, amount: 120 }] }],
    why: 'Steady.',
    title: 'Steady',
  };
  const converted = convertAiDraft(draft, { id: 'plansession1', thresholdPaceSecondsPer500m: 140 });
  if (!converted.ok) throw new Error('draft');
  const session = { id: 's1', name: 'Steady', workout: converted.workout, draft, availableSeconds: 1800 };
  return {
    id: 'p1',
    accepted: false,
    milestones: [],
    goal: 'Habit',
    trainingPlan: 'Build.',
    weeks: 2,
    daysPerWeek: 2,
    sessionCount: 4,
    nextIndex: 0,
    thresholdPaceSecondsPer500m: 140,
    previousThresholdPaceSecondsPer500m: null,
    pacesUpdated: false,
    version: 1,
    updatedAt: 1,
    sessions: [session, { ...session, id: 's2' }, { ...session, id: 's3' }, { ...session, id: 's4' }],
    ...over,
  };
}

test('decode repairs the JSON mistakes the coach still sends', () => {
  expect(decode('plain')).toBe('plain');
  expect(decode('{"a":1}')).toEqual({ a: 1 });
  expect(decode('{"a":"x\\"y"}')).toEqual({ a: 'x"y' });
  expect(decode('[{"weeks":1,"workouts":[]},{"weeks":2,"workouts":[]}]')).toEqual([
    { weeks: 1, workouts: [] },
    { weeks: 2, workouts: [] },
  ]);
  expect(decode('[{"weeks":1,"workouts":[{"title":"a\\nb"}]}')).toEqual(
    expect.anything()
  );
  expect(typeof decode('[{"weeks":1 "workouts":[]}]')).toBe('string');
  expect(decode('[{"startWeek":1},{"startWeek":2}]')).toEqual([
    { startWeek: 1 },
    { startWeek: 2 },
  ]);
  expect(decode('[{"a":1}],[{"a":2}]')).toEqual(expect.anything());
  expect(decode('{"a":1}}')).toEqual({ a: 1 });
  expect(decode('[{"weeks":1}] ]')).toEqual([{ weeks: 1 }]);
  expect(decode('[1,2')).toEqual(expect.anything());
  expect(decode('{"a":[1,2}')).toEqual(expect.anything());
  expect(decode('[{"weeks":1},]')).toEqual(expect.anything());
  expect(record('{"ok":true}')).toEqual({ ok: true });
});

test('normalizeDraft accepts flat steps and rejects unsafe groups', () => {
  expect(
    normalizeDraft({
      steps: [
        { effort: ' Steady ', minutes: '2', repeat: '2', recoveryMinutes: 1, recoveryEffort: 'Easy' },
        { effort: 'easy', meters: 500 },
      ],
      why: '  Build.  ',
    })
  ).toEqual(expect.objectContaining({ why: 'Build.' }));
  expect(() => normalizeDraft({ steps: 'nope' })).toThrow(/JSON/);
  expect(() => normalizeDraft({ steps: [] })).toThrow(/array/);
  expect(() =>
    normalizeDraft({ steps: Array.from({ length: 501 }, () => ({ effort: 'easy', minutes: 1 })) })
  ).toThrow(/500/);
  expect(() =>
    normalizeDraft({ steps: [{ effort: 'easy', minutes: 2, pace: 120 }] })
  ).toThrow(/paces/);
  expect(() =>
    normalizeDraft({ steps: [{ effort: 'easy', minutes: 2, repeat: 0 }] })
  ).toThrow(/whole number/);
  expect(() =>
    normalizeDraft({ steps: [{ effort: 'easy', minutes: 2, meters: 500 }] })
  ).toThrow(/either minutes or meters/);
  expect(() =>
    normalizeDraft({ steps: [{ steps: 'nope', repeat: 2 }] })
  ).toThrow(/JSON|array/);
  expect(() =>
    normalizeDraft({ steps: [{ steps: [{ steps: [{ effort: 'easy', minutes: 1 }] }], repeat: 1 }] })
  ).toThrow(/simple steps/);
  expect(
    normalizeDraft({
      steps: [
        {
          repeat: 2,
          recoveryMinutes: 1,
          steps: [{ effort: 'steady', minutes: 2 }],
        },
      ],
    })
  ).toEqual(expect.objectContaining({ blocks: expect.any(Array) }));
  expect(
    normalizeDraft({
      steps: [{ effort: 'easy', minutes: 0 }, { effort: 'easy', minutes: 10 }],
    }, true)
  ).toEqual(expect.objectContaining({ blocks: expect.any(Array) }));
  expect(
    normalizeDraft({
      blocks: [
        {
          repeat: 2,
          steps: Array.from({ length: 12 }, () => ({ effort: 'easy', endsBy: 'time', amount: 60 })),
        },
      ],
    })
  ).toEqual(expect.objectContaining({ blocks: expect.any(Array) }));
  expect(workoutInput({ draft: { steps: [{ effort: 'easy', minutes: 8 }] } })).toEqual(
    expect.objectContaining({ draft: expect.any(Object) })
  );
  expect(workoutInput({ blocks: [{ steps: [{ effort: 'easy', endsBy: 'time', amount: 600 }] }] })).toEqual(
    expect.objectContaining({ draft: expect.any(Object) })
  );
  expect(() =>
    workoutInput({ main: [{ effort: 'easy' }], availableMinutes: 0 })
  ).toThrow(/availableMinutes/);
});

test('training goal parsing rejects incomplete coach input', () => {
  expect(() => parseTrainingGoal({ ...goal, goal: '' })).toThrow(/goal/);
  expect(() => parseTrainingGoal({ ...goal, goal: { fitness: 'x' } })).toThrow(/objective/);
  expect(() => parseTrainingGoal({ ...goal, trainingPlan: '' })).toThrow(/trainingPlan/);
  expect(() => parseTrainingGoal({ ...goal, daysPerWeek: 9 })).toThrow(/daysPerWeek/);
  expect(() => parseTrainingGoal({ ...goal, availableMinutes: 0 })).toThrow(/availableMinutes/);
  expect(parseTrainingGoal({ ...goal, weeks: 104, daysPerWeek: 7 }).weeks).toBe(104);
  expect(
    parseTrainingGoal({
      ...goal,
      goal: { objective: 'Habit', fitness: '  ', technique: 'Catch.', progress: '' },
    }).trainingPlan
  ).toContain('Catch');

  const current = planView({ weeks: null, daysPerWeek: null, trainingPlan: undefined });
  expect(parseTrainingRevision({}, current).daysPerWeek).toBe(3);
  expect(parseTrainingRevision({ availableMinutes: 25, weeks: 6 }, current).availableMinutes).toBe(25);
});

test('coaching helpers describe plans, hide private fields, and flag unsafe workouts', () => {
  expect(coachingTools('plan', false, true).some((tool) => tool.name === 'revise_training_goal')).toBe(true);
  expect(coachingTools('workout', true).some((tool) => tool.name === 'write_workouts')).toBe(true);
  expect(coachingTools('goal').some((tool) => tool.name === 'write_goals')).toBe(true);
  expect(trainingWorkoutTools(true).length).toBeGreaterThan(0);
  expect(safeContext({ pace: 140, email: 'a@b.c', nested: [{ notes: 'secret', ok: 1 }] })).toEqual({
    pace: 140,
    nested: [{ ok: 1 }],
  });
  expect(safeContext(['keep', 'coach@example.com'])).toEqual(['keep']);
  expect(safeContext('plain')).toBe('plain');

  const view = planView();
  expect(planForModel(null)).toBeNull();
  expect(planForModel(view)).toEqual(expect.objectContaining({ workouts: expect.any(Array) }));
  expect(planForModel(planView({ daysPerWeek: null }))).toEqual(expect.objectContaining({ workouts: expect.any(Array) }));
  expect(planSummary(view).sessionCount).toBe(4);
  expect(
    planSummary(
      planView({
        sport: 'Kayaking',
        baseline: { sport: 'Kayaking' } as never,
        daysPerWeek: 2,
        sessions: [
          {
            ...view.sessions[0],
            workout: {
              ...view.sessions[0].workout,
              coaching: { sport: 'Kayaking', test: 'standard' },
            },
          },
          ...view.sessions.slice(1),
        ],
      })
    ).baselineTests
  ).toEqual(expect.any(Array));

  const distance = {
    title: 'Meters',
    blocks: [
      {
        repeat: 1,
        steps: [
          { effort: 'easy' as const, endsBy: 'distance' as const, amount: 500 },
          { effort: 'rest' as const, endsBy: 'time' as const, amount: 60 },
        ],
      },
    ],
    why: '',
  };
  expect(draftForModel(distance).steps).toEqual(
    expect.arrayContaining([expect.objectContaining({ meters: 500 })])
  );
  expect(
    draftForModel({
      blocks: [
        {
          repeat: 3,
          steps: [
            { effort: 'threshold', endsBy: 'time', amount: 120 },
            { effort: 'easy', endsBy: 'time', amount: 60 },
          ],
        },
      ],
      why: 'Intervals.',
    }).steps
  ).toEqual([expect.objectContaining({ repeat: 3, recoveryMinutes: 1 })]);
  expect(minutes(view.sessions[0].workout)).toBeGreaterThan(0);

  expect(
    conversionError([{ path: '', message: 'bad' }, { path: 'steps', message: 'pace' }], distance, null)
  ).toContain('threshold');
  expect(conversionError([{ path: 'x', message: 'bad' }], { blocks: [] }, 140)).toBe('x: bad');

  expect(resolvePhaseStarts([{ weeks: 4 }], 8)).toEqual([{ weeks: 4 }]);
  expect(() => resolvePhaseStarts([{ startWeek: 1 }, { startWeek: 5 }], undefined)).toThrow(/weeks/);
  expect(() => resolvePhaseStarts([{ startWeek: 2 }], 8)).toThrow(/week 1/);
  expect(() => resolvePhaseStarts([{ startWeek: 1 }, { weeks: 2 }], 8)).toThrow(/startWeek/);
  expect(() => resolvePhaseStarts([{ startWeek: 1 }, { startWeek: 1 }], 8)).toThrow(/increase/);
  expect(resolvePhaseStarts([{ startWeek: 1 }, { startWeek: 5 }], 8)).toEqual([
    { weeks: 4 },
    { weeks: 4 },
  ]);

  expect(missingOverviewPhases('Weeks 1-4: base.', [{ startWeek: 1 }], 8)).toEqual([]);
  expect(
    missingOverviewPhases('Weeks 1-4: base.\nWeeks 5-8: build.', [{}, { startWeek: 5 }], 8)
  ).toEqual([]);
  expect(
    missingOverviewPhases('Weeks 8-1: bad.\nWeeks 1-4: base.\nWeeks 9-12: late.', [
      { startWeek: 1 },
      { startWeek: 5 },
    ], 8)
  ).toEqual([]);
  expect(workoutCoachingIssues('nope')).toEqual([]);
  expect(
    workoutCoachingIssues([
      {
        workouts: [
          {
            title: 'Easy',
            pattern: 'continuous',
            main: [{ effort: 'easy' }],
            progressTo: { title: 'Time trial' },
            alternate: { pattern: 'continuous', main: [{ effort: 'hard' }] },
          },
        ],
      },
      { workouts: 'nope' },
    ]).length
  ).toBeGreaterThan(0);

  expect(visibleText('Lead</thinking>\nVisible')).toBe('Visible');
  expect(isDegenerateText('hello there')).toBe(false);
  expect(
    isDegenerateText(Array.from({ length: 8 }, (_, i) => (i < 4 ? 'same' : `line ${i}`)).join('\n'))
  ).toBe(false);
  expect(isDegenerateText('aaaa'.repeat(12))).toBe(false);
  expect(isDegenerateText(('....').repeat(12))).toBe(false);
});

test('proposePlan rejects incomplete schedules before saving', async () => {
  await expect(proposePlan('u', { ...goal, goal: '' }, null)).rejects.toThrow(/goal/);
  await expect(proposePlan('u', { ...goal, daysPerWeek: undefined, workouts: [] }, null)).rejects.toThrow(
    /daysPerWeek/
  );
  await expect(proposePlan('u', { ...goal, workouts: 'nope' }, null)).rejects.toThrow(/workouts/);
  await expect(
    proposePlan('u', { ...goal, workouts: [{ sessions: 1, steps: [{ effort: 'easy', minutes: 10 }] }], repeat: 0 }, null)
  ).rejects.toThrow(/repeat|whole/);
  await expect(
    proposePlan(
      'u',
      {
        ...goal,
        workouts: [{ sessions: 400, steps: [{ effort: 'easy', minutes: 10 }] }],
        repeat: 2,
      },
      null
    )
  ).rejects.toThrow(/at most/);
  await expect(
    proposePlan('u', { ...goal, workouts: [{ availableMinutes: 0, steps: [{ effort: 'easy', minutes: 10 }] }] }, null)
  ).rejects.toThrow(/workouts/);
  await expect(
    proposePlan(
      'u',
      { ...goal, workouts: [{ steps: [{ effort: 'easy', endsBy: 'distance', amount: 400 }] }] },
      null
    )
  ).rejects.toThrow(/workouts|threshold|minutes|distance|pace/i);
  await expect(proposePlan('u', { ...goal, schedule: 'nope' }, null)).rejects.toThrow(/workouts|schedule|array/i);
  await expect(
    proposePlan('u', { ...goal, schedule: [{ repeat: 1, workouts: [] }] }, null)
  ).rejects.toThrow(/workouts/);
  await expect(
    proposePlan(
      'u',
      { ...goal, sessions: [{ draft: { steps: [{ effort: 'nope', minutes: 10 }] } }] },
      null
    )
  ).rejects.toThrow(/schedule|effort|steps/i);
  await expect(
    proposePlan(
      'u',
      {
        ...goal,
        schedule: Array.from({ length: 1 }, () => ({
          repeat: 400,
          workouts: [
            { steps: [{ effort: 'easy', minutes: 10 }] },
            { steps: [{ effort: 'steady', minutes: 10 }] },
          ],
        })),
      },
      null
    )
  ).rejects.toThrow(/at most/);

  const saved = await proposePlan(
    'u',
    {
      ...goal,
      workouts: [
        {
          availableMinutes: 30,
          sessions: 2,
          steps: [{ effort: 'easy', minutes: 20 }],
        },
      ],
      repeat: 2,
    },
    140
  );
  expect(writeProposedPlan).toHaveBeenCalled();
  expect(saved).toEqual(expect.objectContaining({ goal: goal.goal }));

  await proposePlan(
    'u',
    {
      ...goal,
      schedule: [{ repeat: 1, workouts: [{ steps: [{ effort: 'steady', minutes: 20 }] }] }],
    },
    null
  );
  await proposePlan(
    'u',
    {
      ...goal,
      sessions: [{ steps: [{ effort: 'easy', minutes: 20 }] }],
    },
    null
  );
});
