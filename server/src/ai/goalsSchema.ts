import { z } from 'zod';

export const MAX_GOAL_QUESTIONS = 6;
export const CONVERSATION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const sport = z.enum(['StandUpPaddling', 'Rowing', 'Canoeing', 'Kayaking']);
const experience = z.enum(['beginner', 'intermediate', 'advanced']);
const ageRange = z.enum(['under-20', '20-29', '30-39', '40-49', '50-59', '60-69', '70-plus']);

const shortText = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => shortText(max).nullable();

/** Structured goal fields. Heart rate and pace numbers are not part of a goal. */
export const goalDraft = z.strictObject({
  goal: optionalText(400),
  targetDate: optionalText(40),
  daysPerWeek: z.number().int().min(1).max(7).nullable(),
  minutesPerSession: z.number().int().min(5).max(180).nullable(),
  experience: experience.nullable(),
  otherTraining: optionalText(400),
  injuriesOrLimits: optionalText(400),
  likedWorkouts: optionalText(400),
  dislikedWorkouts: optionalText(400),
  sport: sport.nullable(),
});

export const confirmedGoals = goalDraft.extend({
  goal: shortText(400),
});

export const nextQuestion = z.strictObject({
  text: shortText(400),
  quickAnswers: z.array(shortText(80)).max(6),
});

/** Fixed shape of every model reply in the goals conversation. */
export const goalsReply = z.strictObject({
  message: shortText(800),
  nextQuestion: nextQuestion.nullable(),
  goals: goalDraft,
});

export const goalsTurnBody = z.strictObject({
  statement: shortText(400).optional(),
  answer: shortText(400).optional(),
});

export const confirmGoalsBody = z.strictObject({
  goals: confirmedGoals,
  version: z.number().int().nonnegative().nullable().optional(),
});

export const goalTextBody = z.strictObject({
  text: z.string().max(4000),
  version: z.number().int().nonnegative().nullable().optional(),
});

export const putGoalsBody = z.union([confirmGoalsBody, goalTextBody]);

export const safetyBody = z.strictObject({
  acknowledged: z.literal(true),
});

export type GoalDraft = z.infer<typeof goalDraft>;
export type ConfirmedGoals = z.infer<typeof confirmedGoals>;
export type GoalsReply = z.infer<typeof goalsReply>;
export type GoalsTurnBody = z.infer<typeof goalsTurnBody>;
export type ConfirmGoalsBody = z.infer<typeof confirmGoalsBody>;
export type GoalTextBody = z.infer<typeof goalTextBody>;
export type PutGoalsBody = z.infer<typeof putGoalsBody>;

export const EMPTY_GOALS: GoalDraft = {
  goal: null,
  targetDate: null,
  daysPerWeek: null,
  minutesPerSession: null,
  experience: null,
  otherTraining: null,
  injuriesOrLimits: null,
  likedWorkouts: null,
  dislikedWorkouts: null,
  sport: null,
};

export const GOAL_TOPICS = [
  'goal',
  'targetDate',
  'daysPerWeek',
  'minutesPerSession',
  'experience',
  'otherTraining',
  'injuriesOrLimits',
  'likedWorkouts',
  'dislikedWorkouts',
  'sport',
] as const;

export type GoalTopic = (typeof GOAL_TOPICS)[number];

export interface KnownGoalContext {
  sport: z.infer<typeof sport> | null;
  experience: z.infer<typeof experience> | null;
  ageRange: z.infer<typeof ageRange> | null;
  recentPaddleErgWorkouts: number;
  confirmed: ConfirmedGoals | null;
}

export interface GoalsConversation {
  startedAt: number;
  updatedAt: number;
  expiresAt: number;
  statement: string;
  answers: string[];
  questionsAsked: number;
  draft: GoalDraft;
  lastReply: GoalsReply | null;
}
