import { convertAiDraft } from '@paddleerg/shared';
import { containsPrivateData } from '../privacy';
import { parseWorkoutDrafts } from '../workoutParse';
import { workoutPrompt } from '../workoutPrompt';
import type { WorkoutModelContext } from '../workoutContext';

const draft = {
  blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'time', amount: 1200 }] }],
  why: 'Easy aerobic work for the week.',
};

const context: WorkoutModelContext = {
  goals: {
    goal: 'Finish a 5 km paddle',
    targetDate: null,
    daysPerWeek: 3,
    minutesPerSession: 30,
    experience: 'intermediate',
    otherTraining: null,
    injuriesOrLimits: null,
    likedWorkouts: null,
    dislikedWorkouts: null,
    sport: 'Kayaking',
  },
  bands: {
    sport: 'Kayaking',
    thresholdPaceSecondsPer500m: 150,
    paceBands: [{ name: 'easy', fromShare: 0.8, toShare: 0.9 }],
    maxHeartRateBpm: 180,
    maxHeartRateSource: 'age',
  },
  ageRange: '40-49',
  recentTraining: [{ daysAgo: 1, activeMinutes: 25, distanceMeters: 4000, hard: false, sport: 'Kayaking' }],
  allowedLoad: {
    newUser: false,
    maxSessionMinutes: 40,
    hardSessionsLast7Days: 1,
    hardAllowedToday: true,
    remainingWeeklyMinutes: 50,
  },
  feeling: 'good',
};

test('the prompt carries goals, bands and load, and no private fields', () => {
  const prompt = workoutPrompt(context);
  expect(prompt.system).toContain('design paddle-erg workouts');
  expect(prompt.user).toContain('Finish a 5 km paddle');
  expect(prompt.user).toContain('"thresholdPaceSecondsPer500m":150');
  expect(prompt.user).not.toMatch(/birthYear|strava|email|samples|accountId/i);
  expect(containsPrivateData(context)).toBeNull();
});

test('three valid drafts parse', () => {
  const parsed = parseWorkoutDrafts(JSON.stringify({ workouts: [draft, draft, draft] }));
  expect(parsed).toHaveLength(3);
  expect(convertAiDraft(parsed[0], { id: 'ai-unit-1', thresholdPaceSecondsPer500m: 150 }).ok).toBe(true);
});

test('a reply that sets a pace or includes private data is rejected', () => {
  expect(() =>
    parseWorkoutDrafts(
      JSON.stringify({
        workouts: [{ ...draft, why: 'Hold 2:30 /500m on the work pieces.' }, draft, draft],
      })
    )
  ).toThrow(/pace/);
  expect(() =>
    parseWorkoutDrafts(
      JSON.stringify({
        workouts: [{ ...draft, why: 'Write to coach@example.com' }, draft, draft],
      })
    )
  ).toThrow(/private/);
});

test('strokes and nested repeats never become workouts', () => {
  expect(() =>
    parseWorkoutDrafts(
      JSON.stringify({
        workouts: [
          { blocks: [{ repeat: 1, steps: [{ effort: 'easy', endsBy: 'strokes', amount: 20 }] }], why: 'No.' },
          draft,
          draft,
        ],
      })
    )
  ).toThrow();
});
