import { z } from 'zod';

export const goalTextBody = z.strictObject({
  text: z.string().max(4000),
  version: z.number().int().nonnegative().nullable().optional(),
});

export const safetyBody = z.strictObject({
  acknowledged: z.literal(true),
});

export type GoalTextBody = z.infer<typeof goalTextBody>;
