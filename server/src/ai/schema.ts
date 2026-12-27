import { z } from 'zod';

const sport = z.enum(['StandUpPaddling', 'Rowing', 'Canoeing', 'Kayaking']);
const paceStatus = z.enum(['starting', 'out_of_date', 'confident', 'cautious']);
const ageRange = z.enum(['under-20', '20-29', '30-39', '40-49', '50-59', '60-69', '70-plus']);
const hrSource = z.enum(['user', 'measured', 'age']);

const paceBand = z.strictObject({
  name: z.enum(['Easy', 'Steady', 'Threshold', 'Hard']),
  fastSecondsPer500m: z.number().int().min(60).max(900),
  slowSecondsPer500m: z.number().int().min(60).max(900),
});

const heartRateZone = z.strictObject({
  zone: z.number().int().min(1).max(5),
  name: z.string().min(1).max(20),
  lowBpm: z.number().int().min(40).max(230),
  highBpm: z.number().int().min(40).max(240).nullable(),
});

/** Finished band numbers only. Unknown fields are rejected so identifiers cannot slip in. */
export const bandExplainBody = z.strictObject({
  sport,
  paceStatus,
  thresholdPaceSecondsPer500m: z.number().int().min(60).max(900).nullable(),
  paceBands: z.array(paceBand).max(4),
  maxHeartRateBpm: z.number().int().min(80).max(230).nullable(),
  maxHeartRateSource: hrSource.nullable(),
  ageRange: ageRange.nullable(),
  heartRateZones: z.array(heartRateZone).max(5),
  recentWorkouts: z.number().int().min(0).max(500),
  recentHardEfforts: z.number().int().min(0).max(500),
});

export const consentBody = z.strictObject({
  enabled: z.boolean(),
});

export const explanationReply = z.strictObject({
  meaning: z.string().min(1).max(800),
  basedOn: z.string().min(1).max(800),
  improve: z.string().min(1).max(800),
  oddWorkout: z.string().min(1).max(400).nullable(),
});

export type BandExplainBody = z.infer<typeof bandExplainBody>;
export type ExplanationReply = z.infer<typeof explanationReply>;
