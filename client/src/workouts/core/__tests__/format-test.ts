import { expandWorkout, parseWorkout, workoutTotals } from '../format';
import { suggestedName, totalsDetail, totalsLabel, workoutDescription } from '../labels';
import { manual, meters, paddle, rest, seconds, strokes, workout } from './fixtures';

const fiveByTwo = workout([{ repeat: 5, steps: [paddle(seconds(120)), rest(seconds(120))] }]);
const fourBy500 = workout([
  {
    repeat: 4,
    steps: [paddle(meters(500), { type: 'pace', secondsPer500m: 150 }), rest(seconds(90))],
  },
]);

function errorsFor(input: unknown) {
  const result = parseWorkout(input);
  return result.ok ? [] : result.errors.map((e) => e.path);
}

describe('parseWorkout', () => {
  test('accepts a valid workout after a JSON round trip', () => {
    const mixed = workout([
      { repeat: 1, steps: [paddle(manual, { type: 'strokeRate', spm: 50 })] },
      {
        repeat: 3,
        steps: [
          paddle(strokes(40), { type: 'power', watts: 150 }),
          paddle(meters(200)),
          rest(manual),
        ],
      },
    ]);
    expect(parseWorkout(JSON.parse(JSON.stringify(mixed)))).toEqual({ ok: true, workout: mixed });
  });

  test('drops unknown fields and trims text', () => {
    const result = parseWorkout({ ...fiveByTwo, name: '  Twos ', extra: 1 });
    expect(result).toEqual({ ok: true, workout: { ...fiveByTwo, name: 'Twos' } });
  });

  test('treats a missing target as none', () => {
    const result = parseWorkout({
      ...fiveByTwo,
      blocks: [{ repeat: 1, steps: [{ kind: 'paddle', end: seconds(60) }] }],
    });
    expect(result.ok && result.workout.blocks[0].steps[0].target).toBeNull();
  });

  test('rejects other versions and non-objects', () => {
    expect(errorsFor(null)).toEqual(['']);
    expect(errorsFor([])).toEqual(['']);
    expect(errorsFor({ ...fiveByTwo, version: 2 })).toEqual(['version']);
    expect(errorsFor({ ...fiveByTwo, version: undefined })).toEqual(['version']);
  });

  test('reports the path of every problem', () => {
    expect(
      errorsFor({
        version: 1,
        id: '',
        name: 'x'.repeat(61),
        skipLastRest: 'yes',
        blocks: [
          { repeat: 0, steps: [{ kind: 'swim', end: { type: 'time', seconds: 1.5 } }] },
          {
            repeat: 2,
            steps: [
              { kind: 'rest', end: { type: 'laps' }, target: { type: 'power', watts: 100 } },
              { kind: 'paddle', end: { type: 'distance', meters: '500' }, target: { type: 'zone' } },
            ],
          },
          { repeat: 1, steps: [] },
        ],
      }).sort()
    ).toEqual(
      [
        'skipLastRest',
        'id',
        'name',
        'blocks[0].repeat',
        'blocks[0].steps[0].kind',
        'blocks[0].steps[0].end.seconds',
        'blocks[1].steps[0].end.type',
        'blocks[1].steps[0].target',
        'blocks[1].steps[1].end.meters',
        'blocks[1].steps[1].target.type',
        'blocks[2].steps',
      ].sort()
    );
  });

  test('needs a paddle step and limits the expanded length', () => {
    expect(errorsFor(workout([]))).toEqual(['blocks']);
    expect(errorsFor(workout([{ repeat: 2, steps: [rest(seconds(60))] }]))).toEqual(['blocks']);
    const long = { repeat: 99, steps: Array.from({ length: 6 }, () => paddle(seconds(10))) };
    expect(errorsFor(workout([long]))).toEqual(['blocks']);
  });
});

describe('expandWorkout', () => {
  test('writes out repeats and skips the last rest', () => {
    const steps = expandWorkout(fiveByTwo);
    expect(steps).toHaveLength(9);
    expect(steps[8]).toMatchObject({ kind: 'paddle', round: 5, blockIndex: 0, stepIndex: 0 });
  });

  test('keeps the last rest when asked', () => {
    const steps = expandWorkout({ ...fiveByTwo, skipLastRest: false });
    expect(steps).toHaveLength(10);
    expect(steps[9].kind).toBe('rest');
  });

  test('keeps the order of several steps in a repeat', () => {
    const steps = expandWorkout(
      workout([
        { repeat: 2, steps: [paddle(seconds(30)), paddle(meters(100)), rest(seconds(10))] },
        { repeat: 1, steps: [paddle(manual)] },
      ])
    );
    expect(steps.map((s) => `${s.blockIndex}.${s.round}.${s.stepIndex}`)).toEqual([
      '0.1.0',
      '0.1.1',
      '0.1.2',
      '0.2.0',
      '0.2.1',
      '0.2.2',
      '1.1.0',
    ]);
  });
});

describe('totals and labels', () => {
  test('time workouts have an exact length', () => {
    expect(workoutTotals(fiveByTwo)).toEqual({
      seconds: 1080,
      secondsEstimated: false,
      paddleSeconds: 600,
      paddleMeters: null,
      paddleMetersEstimated: false,
    });
    expect(totalsLabel(fiveByTwo)).toBe('18:00 total');
    expect(suggestedName(fiveByTwo)).toBe('5 × 2:00');
    expect(workoutDescription(fiveByTwo)).toBe('5 × 2:00, 2:00 rest');
  });

  test('a pace target gives distance workouts an estimated length', () => {
    expect(workoutTotals(fourBy500)).toMatchObject({
      seconds: 870,
      secondsEstimated: true,
      paddleMeters: 2000,
      paddleMetersEstimated: false,
    });
    expect(totalsLabel(fourBy500)).toBe('About 14:30, 2,000 m paddling');
    expect(workoutDescription(fourBy500)).toBe('4 × 500 m at 2:30, 1:30 rest');
  });

  test('the builder total splits out paddling', () => {
    expect(totalsDetail(fiveByTwo)).toBe('18:00, 10:00 paddling');
    expect(totalsDetail(fourBy500)).toBe('About 14:30, 2,000 m');
    expect(totalsDetail(workout([{ repeat: 1, steps: [paddle(seconds(60))] }]))).toBe('1:00');
    expect(totalsDetail(workout([{ repeat: 1, steps: [paddle(manual)] }]))).toBe('1 step');
    const paced = paddle(seconds(300), { type: 'pace', secondsPer500m: 150 });
    expect(totalsDetail(workout([{ repeat: 1, steps: [paced] }]))).toBe('5:00, about 1,000 m');
  });

  test('open steps leave the length unknown', () => {
    const open = workout([{ repeat: 1, steps: [paddle(manual), rest(manual), paddle(strokes(20))] }]);
    expect(workoutTotals(open).seconds).toBeNull();
    expect(totalsLabel(open)).toBe('3 steps');
    expect(workoutDescription(open)).toBe('Open paddle, open rest, 20 strokes');
  });

  test('names several paddle steps and long workouts', () => {
    expect(
      suggestedName(
        workout([{ repeat: 3, steps: [paddle(seconds(30)), paddle(meters(1000)), rest(manual)] }])
      )
    ).toBe('3 × (0:30, 1,000 m)');
    const long = workout(
      Array.from({ length: 12 }, () => ({ repeat: 1, steps: [paddle(seconds(3700))] }))
    );
    expect(suggestedName(long).length).toBeLessThanOrEqual(60);
  });
});
