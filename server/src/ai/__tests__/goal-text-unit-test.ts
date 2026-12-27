import { normalizeGoalText, todayGoalsFromText } from '../goalText';
import { ageRangeFromBirthYear } from '../known';
import { containsPrivateData } from '../privacy';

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
  expect(containsPrivateData({ text: 'Race a 5 km' })).toBeNull();
});

test('age is sent as a range, never a birth year', () => {
  const now = new Date('2026-12-27');
  expect(ageRangeFromBirthYear(1980, now)).toBe('40-49');
  expect(ageRangeFromBirthYear(null, now)).toBeNull();
});
