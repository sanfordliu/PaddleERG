import { z } from 'zod';
import { AI_WORKOUT_LIMITS } from '@paddleerg/shared';

const effort = z.enum(['easy', 'steady', 'threshold', 'hard', 'rest']);
const endsBy = z.enum(['time', 'distance']);

export const aiDraftStep = z.strictObject({
  effort,
  endsBy,
  amount: z.number().int().min(1).max(100_000),
});

export const aiDraftBlock = z.strictObject({
  repeat: z.number().int().min(1).max(AI_WORKOUT_LIMITS.repeat),
  steps: z.array(aiDraftStep).min(1).max(AI_WORKOUT_LIMITS.stepsPerBlock),
});

export const aiWorkoutDraft = z.strictObject({
  blocks: z.array(aiDraftBlock).min(1).max(AI_WORKOUT_LIMITS.blocks),
  why: z.string().trim().min(1).max(AI_WORKOUT_LIMITS.whyLength),
});

export const aiWorkoutsReply = z.strictObject({
  workouts: z.array(aiWorkoutDraft).length(AI_WORKOUT_LIMITS.drafts),
});

export const generateWorkoutsBody = z.strictObject({
  /** Optional. Code still loads goals, bands and history from the account. */
  feeling: z
    .enum(['good', 'tired', 'sore', 'ill', 'pain', 'chest-pain', 'fainting', 'breathless'])
    .optional(),
});

export type AiWorkoutDraft = z.infer<typeof aiWorkoutDraft>;
export type AiWorkoutsReply = z.infer<typeof aiWorkoutsReply>;
export type GenerateWorkoutsBody = z.infer<typeof generateWorkoutsBody>;
