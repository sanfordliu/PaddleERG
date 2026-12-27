import { suggestedName, totalsDetail, totalsLabel, workoutDescription } from '../labels';
import { manual, meters, paddle, rest, seconds, strokes, workout } from './fixtures';

const fiveByTwo = workout([{ repeat: 5, steps: [paddle(seconds(120)), rest(seconds(120))] }]);
const fourBy500 = workout([
  {
    repeat: 4,
    steps: [paddle(meters(500), { type: 'pace', secondsPer500m: 150 }), rest(seconds(90))],
  },
]);

describe('labels', () => {
  test('time workouts have an exact length', () => {
    expect(totalsLabel(fiveByTwo)).toBe('18:00 total');
    expect(suggestedName(fiveByTwo)).toBe('5 × 2:00');
    expect(workoutDescription(fiveByTwo)).toBe('5 × 2:00, 2:00 rest');
  });

  test('a pace target gives distance workouts an estimated length', () => {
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
