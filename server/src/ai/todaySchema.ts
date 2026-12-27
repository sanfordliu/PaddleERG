import { z } from 'zod';
import { TODAY_SHORTLIST } from '@paddleerg/shared';

const feeling = z.enum([
  'good',
  'tired',
  'sore',
  'ill',
  'pain',
  'chest-pain',
  'fainting',
  'breathless',
]);

export const chooseTodayBody = z.strictObject({
  feeling,
  otherTraining: z.enum(['none', 'easy', 'hard']),
  /** Saved or built-in IDs, already ranked by the app. At most five. */
  workoutIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{8,64}$/)).min(1).max(TODAY_SHORTLIST),
});

export type ChooseTodayBody = z.infer<typeof chooseTodayBody>;
