import { z } from 'zod';

export const consentBody = z.strictObject({
  enabled: z.boolean(),
});
