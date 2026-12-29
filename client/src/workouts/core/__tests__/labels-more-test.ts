import {
  coachedWorkoutDescription,
  endLabel,
  formatClock,
  formatMeters,
  suggestedName,
  targetLabel,
  totalsDetail,
  totalsLabel,
  workoutDescription,
} from '../labels';
import { manual, meters, paddle, rest, seconds, workout } from './fixtures';

describe('remaining label branches', () => {
  test('clock, meters, ends, and targets', () => {
    expect(formatClock(3661)).toBe('1:01:01');
    expect(formatMeters(1500.4)).toBe('1,500 m');
    expect(endLabel({ type: 'strokes', count: 12 })).toBe('12 strokes');
    expect(targetLabel({ type: 'power', watts: 140 })).toBe('140 W');
    expect(targetLabel({ type: 'strokeRate', spm: 62 })).toBe('62 SPM');
  });

  test('open rest and mixed repeats', () => {
    expect(workoutDescription(workout([{ repeat: 1, steps: [rest(manual)] }]))).toBe('Open rest');
    expect(
      workoutDescription(
        workout([{ repeat: 3, steps: [paddle(seconds(30)), paddle(meters(200)), rest(seconds(15))] }])
      )
    ).toBe('3 × (0:30, 200 m, 0:15 rest)');
  });

  test('coached descriptions fall back and then list efforts', () => {
    const plain = workout([{ repeat: 1, steps: [paddle(seconds(60)), rest(seconds(30))] }]);
    expect(coachedWorkoutDescription(plain)).toBe(workoutDescription(plain));
    const coached = {
      ...plain,
      coaching: { sport: 'Kayaking' as const, efforts: ['steady' as const, 'rest' as const] },
    };
    expect(coachedWorkoutDescription(coached)).toBe('1:00 steady, 0:30 rest');
    expect(
      coachedWorkoutDescription(
        {
          blocks: [{ repeat: 2, steps: [paddle(seconds(20)), rest(seconds(10))] }],
          coaching: { sport: 'Kayaking', efforts: ['easy', 'rest'] },
        },
        {
          blocks: [
            {
              repeat: 2,
              steps: [
                { effort: 'easy', endsBy: 'time', amount: 20 },
                { effort: 'rest', endsBy: 'time', amount: 10 },
              ],
            },
          ],
        }
      )
    ).toBe('2 × (0:20 easy, 0:10 rest)');
  });

  test('totals fall back to step counts and suggested names stay short', () => {
    const open = workout([{ repeat: 1, steps: [paddle(manual)] }]);
    expect(totalsLabel(open)).toBe('1 step');
    expect(
      totalsDetail(workout([{ repeat: 1, steps: [paddle(seconds(90)), rest(seconds(30))] }], false))
    ).toBe('2:00, 1:30 paddling');
    expect(suggestedName(workout([{ repeat: 1, steps: [rest(seconds(10))] }]))).toBe('Workout');
  });
});
