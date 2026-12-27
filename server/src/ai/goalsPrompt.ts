import type { GoalDraft, KnownGoalContext } from './goalsSchema';
import { MAX_GOAL_QUESTIONS } from './goalsSchema';

const SYSTEM = `You hold a short goals conversation for a paddle-erg athlete. The athlete states a goal in their own words. Ask one question at a time, at most ${MAX_GOAL_QUESTIONS} questions in the whole conversation, and skip anything already known. Cover the goal and date, days per week, minutes per session, experience, other training, injuries or limits, and workouts they like or dislike, but only when those are still unknown.
Do not set a heart rate, pace, or any other training number. Code owns those.
Reply with JSON only, no markdown, in this shape:
{"message":"...","nextQuestion":{"text":"...","quickAnswers":["..."]}|null,"goals":{"goal":null,"targetDate":null,"daysPerWeek":null,"minutesPerSession":null,"experience":null,"otherTraining":null,"injuriesOrLimits":null,"likedWorkouts":null,"dislikedWorkouts":null,"sport":null}}
message: a short reply to the athlete.
nextQuestion: the next single question, with optional quick answers, or null when the summary can be shown.
goals: the fields filled so far. Keep earlier answers. Use null for anything still unknown.
experience must be beginner, intermediate or advanced when known.
sport must be StandUpPaddling, Rowing, Canoeing or Kayaking when known.
Use plain language. Do not mention names, emails, account IDs, Strava, devices, or second-by-second data.`;

export function goalsPrompt(input: {
  statement: string;
  answers: string[];
  draft: GoalDraft;
  known: KnownGoalContext;
  questionsAsked: number;
}): { system: string; user: string } {
  return {
    system: SYSTEM,
    user: JSON.stringify({
      statement: input.statement,
      answers: input.answers,
      goalsSoFar: input.draft,
      known: {
        sport: input.known.sport,
        experience: input.known.experience,
        ageRange: input.known.ageRange,
        recentPaddleErgWorkouts: input.known.recentPaddleErgWorkouts,
        confirmedGoals: input.known.confirmed,
      },
      questionsAsked: input.questionsAsked,
      maxQuestions: MAX_GOAL_QUESTIONS,
    }),
  };
}

export function goalsRepairPrompt(previous: string, error: string): { system: string; user: string } {
  return {
    system: SYSTEM,
    user: `The previous reply was not valid (${error}). Reply again with JSON only. Ask about something still unknown, or set nextQuestion to null.\nPrevious reply:\n${previous.slice(0, 1500)}`,
  };
}
