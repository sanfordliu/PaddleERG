import { parseGoalsReply, prefillDraft, questionTopic } from '../goalsParse';
import { goalsPrompt } from '../goalsPrompt';
import { EMPTY_GOALS, MAX_GOAL_QUESTIONS, type KnownGoalContext } from '../goalsSchema';
import { ageRangeFromBirthYear } from '../known';
import { containsPrivateData } from '../privacy';

const known: KnownGoalContext = {
  sport: 'Kayaking',
  experience: 'intermediate',
  ageRange: '40-49',
  recentPaddleErgWorkouts: 3,
  confirmed: null,
};

const reply = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    message: 'What date are you aiming for?',
    nextQuestion: { text: 'What date are you aiming for?', quickAnswers: ['No date', 'In 3 months'] },
    goals: { ...EMPTY_GOALS, goal: 'Finish a 5 km paddle', sport: 'Kayaking', experience: 'intermediate' },
    ...over,
  });

test('age is sent as a range, never a birth year', () => {
  const now = new Date('2026-12-27');
  expect(ageRangeFromBirthYear(1980, now)).toBe('40-49');
  expect(ageRangeFromBirthYear(null, now)).toBeNull();
});

test('known sport and experience are filled before the model is asked', () => {
  const draft = prefillDraft(EMPTY_GOALS, known, 'I want to paddle a 5 km race');
  expect(draft.goal).toBe('I want to paddle a 5 km race');
  expect(draft.sport).toBe('Kayaking');
  expect(draft.experience).toBe('intermediate');
});

test('the prompt carries known facts and no private fields', () => {
  const prompt = goalsPrompt({
    statement: 'I want to paddle a 5 km race',
    answers: [],
    draft: prefillDraft(EMPTY_GOALS, known, 'I want to paddle a 5 km race'),
    known,
    questionsAsked: 0,
  });
  expect(prompt.system).toContain('goals conversation');
  expect(prompt.user).toContain('"ageRange":"40-49"');
  expect(prompt.user).not.toMatch(/birthYear|strava|email|samples/i);
  expect(containsPrivateData(JSON.parse(prompt.user))).toBeNull();
});

test('a valid reply keeps the fixed shape and filled fields', () => {
  const parsed = parseGoalsReply(reply(), EMPTY_GOALS, known, 0, MAX_GOAL_QUESTIONS);
  expect(parsed.message).toContain('date');
  expect(parsed.nextQuestion?.quickAnswers).toHaveLength(2);
  expect(parsed.goals.goal).toBe('Finish a 5 km paddle');
});

test('the sixth question is the last one', () => {
  const parsed = parseGoalsReply(reply(), EMPTY_GOALS, known, 6, MAX_GOAL_QUESTIONS);
  expect(parsed.nextQuestion).toBeNull();
});

test('asking about something already known is rejected', () => {
  expect(() =>
    parseGoalsReply(
      reply({
        nextQuestion: { text: 'What is your experience level?', quickAnswers: [] },
      }),
      prefillDraft(EMPTY_GOALS, known, 'Race'),
      known,
      0,
      MAX_GOAL_QUESTIONS
    )
  ).toThrow(/known experience/);
  expect(questionTopic('How many days per week can you train?')).toBe('daysPerWeek');
  expect(
    parseGoalsReply(reply(), prefillDraft(EMPTY_GOALS, known, 'Race'), known, 0, MAX_GOAL_QUESTIONS)
      .nextQuestion?.text
  ).toContain('date');
});

test('the model cannot set heart rate or pace numbers', () => {
  expect(() =>
    parseGoalsReply(
      reply({ message: 'Aim for 145 bpm on easy days.' }),
      EMPTY_GOALS,
      known,
      0,
      MAX_GOAL_QUESTIONS
    )
  ).toThrow(/heart rate or pace/);
  expect(() =>
    parseGoalsReply(
      '{"message":"Hi","nextQuestion":null,"goals":{"goal":"Race","targetDate":null,"daysPerWeek":null,"minutesPerSession":null,"experience":null,"otherTraining":null,"injuriesOrLimits":null,"likedWorkouts":null,"dislikedWorkouts":null,"sport":null,"pace":140}}',
      EMPTY_GOALS,
      known,
      0,
      MAX_GOAL_QUESTIONS
    )
  ).toThrow();
});
