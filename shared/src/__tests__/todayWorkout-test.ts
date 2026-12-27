import { BUILT_IN_WORKOUTS } from '../builtInWorkouts';
import {
  TODAY_LABELS,
  builtInTodayFallback,
  chooseTodayWorkouts,
  declaredTodayIntensity,
  hasManualStep,
  labelTodayShortlist,
  todayCandidateForModel,
  usualStrokeRateSpm,
  type TodayChoiceContext,
} from '../todayWorkout';
import { meters, paddle, rest, seconds, strokes, manual, workout } from './fixtures';

const NOW = Date.parse('2026-12-27T12:00:00Z');
const DAY = 86_400_000;

const trained = [
  { startedAt: NOW - 2 * DAY, activeSeconds: 20 * 60, distanceMeters: 4000, hard: false },
  { startedAt: NOW - 9 * DAY, activeSeconds: 60 * 60, distanceMeters: 5000, hard: false },
  { startedAt: NOW - 16 * DAY, activeSeconds: 60 * 60, distanceMeters: 5000, hard: false },
  { startedAt: NOW - 23 * DAY, activeSeconds: 60 * 60, distanceMeters: 5000, hard: false },
];

function ctx(partial: Partial<TodayChoiceContext> = {}): TodayChoiceContext {
  return {
    now: NOW,
    history: trained,
    thresholdPaceSecondsPer500m: 150,
    usualStrokeRateSpm: 30,
    feeling: 'good',
    otherTraining: 'none',
    goals: { goal: 'Train consistently', minutesPerSession: 20, daysPerWeek: 3, likedWorkouts: null, dislikedWorkouts: null },
    recentSessions: trained.map((session) => ({
      startedAt: session.startedAt,
      activeSeconds: session.activeSeconds,
      hard: session.hard,
    })),
    ...partial,
  };
}

const open = workout([{ repeat: 1, steps: [paddle(manual)] }]);
const strokeEasy = {
  ...workout([{ repeat: 1, steps: [paddle(strokes(600))] }]),
  id: 'saved-strokes',
  name: 'Secret name the model must not see',
};
const savedEasy = {
  ...workout([{ repeat: 1, steps: [paddle(seconds(20 * 60))] }]),
  id: 'saved-easy-20',
  name: 'Athlete typed this',
};
const longHard = {
  ...workout([{ repeat: 1, steps: [paddle(seconds(50 * 60), { type: 'pace', secondsPer500m: 140 })] }]),
  id: 'saved-hard-50',
  name: 'Too hard today',
};

test('usual stroke rate averages recorded sessions', () => {
  expect(usualStrokeRateSpm([28, 32, null, 0])).toBe(30);
  expect(usualStrokeRateSpm([null, undefined])).toBeNull();
});

test('manual workouts stay out of today\'s list', () => {
  expect(hasManualStep(open)).toBe(true);
  const result = chooseTodayWorkouts([{ workout: open }], ctx(), []);
  expect(result.ranked).toEqual([]);
  expect(result.restOnly).toBe(true);
});

test('stroke workouts stay out until a usual stroke rate is known', () => {
  const without = chooseTodayWorkouts([{ workout: strokeEasy, intensity: 'easy' }], ctx({ usualStrokeRateSpm: null }), []);
  expect(without.ranked).toEqual([]);
  const withRate = chooseTodayWorkouts([{ workout: strokeEasy, intensity: 'easy' }], ctx(), []);
  expect(withRate.ranked[0]?.workout.id).toBe('saved-strokes');
  expect(withRate.ranked[0]?.seconds).toBe(20 * 60);
});

test('ill, pain and warning signs offer rest only', () => {
  expect(chooseTodayWorkouts([], ctx({ feeling: 'ill' })).restOnly).toBe(true);
  expect(chooseTodayWorkouts([], ctx({ feeling: 'pain' })).message).toMatch(/Rest only/);
  const medical = chooseTodayWorkouts([], ctx({ feeling: 'chest-pain' }));
  expect(medical.medicalHelp).toBe(true);
  expect(medical.ranked).toEqual([]);
});

test('tired athletes only get easy workouts, and ranking prefers the goal length', () => {
  const result = chooseTodayWorkouts(
    [{ workout: savedEasy, intensity: 'easy' }, { workout: longHard }],
    ctx({ feeling: 'tired' })
  );
  expect(result.ranked.every((entry) => entry.intensity === 'easy')).toBe(true);
  expect(result.ranked[0]?.seconds).toBe(20 * 60);
  expect(result.ranked.some((entry) => entry.workout.id === 'saved-hard-50')).toBe(false);
});

test('the shortlist is at most five and labels A to E', () => {
  const result = chooseTodayWorkouts([{ workout: savedEasy, intensity: 'easy' }], ctx());
  expect(result.ranked.length).toBeGreaterThan(1);
  const labeled = labelTodayShortlist(result.ranked);
  expect(labeled.length).toBeLessThanOrEqual(5);
  expect(labeled.map((row) => row.label)).toEqual(TODAY_LABELS.slice(0, labeled.length));
});

test('the model payload has structure and no workout names or ids', () => {
  const ranked = chooseTodayWorkouts([{ workout: savedEasy, intensity: 'easy' }], ctx()).ranked[0];
  const payload = todayCandidateForModel('A', ranked, 150);
  expect(JSON.stringify(payload)).not.toMatch(/Athlete typed this|saved-easy-20/);
  expect(payload.label).toBe('A');
  expect(payload.steps[0]?.kind).toBe('paddle');
});

test('built-in copies keep their declared effort', () => {
  const easy = BUILT_IN_WORKOUTS[0].workout;
  expect(declaredTodayIntensity({ ...easy, id: 'copy-1' }, 150)).toBe('easy');
});

test('a built-in fallback exists for a new athlete who feels fine', () => {
  const fallback = builtInTodayFallback(ctx({ history: [], recentSessions: [] }));
  expect(fallback?.intensity === 'easy' || fallback?.intensity === 'steady').toBe(true);
});

test('hard other training drops threshold and hard sessions', () => {
  const result = chooseTodayWorkouts([], ctx({ otherTraining: 'hard' }));
  expect(result.ranked.every((entry) => entry.intensity === 'easy' || entry.intensity === 'steady')).toBe(
    true
  );
});

test('liked and disliked words change the ranking', () => {
  const repeats = {
    ...workout([{ repeat: 5, steps: [paddle(seconds(120)), rest(seconds(60))] }]),
    id: 'saved-fives',
  };
  const liked = chooseTodayWorkouts(
    [{ workout: repeats, intensity: 'steady' }, { workout: savedEasy, intensity: 'easy' }],
    ctx({
      goals: {
        goal: 'Train consistently',
        minutesPerSession: 20,
        daysPerWeek: 3,
        likedWorkouts: 'steady',
        dislikedWorkouts: null,
      },
    }),
    []
  );
  expect(liked.ranked[0]?.workout.id).toBe('saved-fives');
});
