import { formatConfirmedGoalsAsText, normalizeGoalText, todayGoalsFromText } from '../goalText';
import { EMPTY_GOALS } from '../goalsSchema';
import { containsPrivateData } from '../privacy';

const confirmed = {
  ...EMPTY_GOALS,
  goal: 'Finish a 5 km paddle',
  daysPerWeek: 3,
  minutesPerSession: 40,
  likedWorkouts: 'Steady distance',
  sport: 'Kayaking' as const,
};

test('structured confirmed goals become readable free-form text', () => {
  const text = formatConfirmedGoalsAsText(confirmed);
  expect(text).toContain('Goal: Finish a 5 km paddle');
  expect(text).toContain('Days per week: 3');
  expect(text).toContain('Minutes per session: 40');
  expect(text).toContain('Sport: Kayaking');
  expect(text).not.toContain('Date:');
  expect(containsPrivateData({ text })).toBeNull();
});

test('goal text is trimmed and ranking still reads the text', () => {
  expect(normalizeGoalText('  Race a 5 km  \r\n')).toBe('Race a 5 km');
  expect(todayGoalsFromText(null)).toBeNull();
  expect(todayGoalsFromText('Train consistently')).toEqual({
    goal: 'Train consistently',
    minutesPerSession: null,
    daysPerWeek: null,
    likedWorkouts: null,
    dislikedWorkouts: null,
  });
});
