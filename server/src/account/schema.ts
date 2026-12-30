import { z } from 'zod';
import { ACCOUNT_LIMITS } from './config';
import { SAMPLE_COLUMNS, SAMPLES_PER_CHUNK, type SampleColumn } from './samples';

/**
 * What the account API accepts. Unknown fields are rejected rather than dropped, because the app
 * deletes its own copy once a workout is saved and a silently dropped field would be lost.
 * Ranges only stop nonsense: an odd reading must never block saving a real workout.
 */

/** No `#`, which separates the parts of a sort key. */
export const WORKOUT_ID = /^[A-Za-z0-9_-]{8,64}$/;

const MAX_TIME = 4_102_444_800_000;
const time = z.number().min(0).max(MAX_TIME).transform(Math.round);
const amount = z
  .number()
  .min(-1e6)
  .max(1e9)
  .transform((v) => Math.round(v * 1000) / 1000);
const reading = amount.nullable();
/** Checks the length first. A plain array schema would check every item of an oversized one. */
const list = <T extends z.ZodType>(item: T, min: number, max: number) =>
  z
    .custom<z.input<T>[]>(
      (v) => Array.isArray(v) && v.length >= min && v.length <= max,
      `Must have ${min} to ${max} items`
    )
    .pipe(z.array(item));
const text = (max: number) => z.string().max(max);
const sport = z.string().regex(/^[A-Za-z]{1,40}$/);
const effort = z.number().min(0).max(10).multipleOf(0.5);

/** Stops at the limit, so deeply nested input cannot overflow the stack here or when stored. */
function isShallow(value: unknown, levels: number): boolean {
  if (typeof value !== 'object' || value === null) return true;
  return levels > 0 && Object.values(value).every((child) => isShallow(child, levels - 1));
}

/** App-owned results whose shape has its own version. Stored as text and never queried. */
const versionedJson = (maxBytes: number) =>
  z
    .looseObject({ version: z.number().int().min(1).max(1000) })
    .refine(
      (v) => isShallow(v, 8) && Buffer.byteLength(JSON.stringify(v)) <= maxBytes,
      `Must be ${maxBytes} bytes or less and nested at most 8 levels`
    );

const summary = z.strictObject({
  /** Version of the app's own saved-workout format. */
  formatVersion: z.number().int().min(1).max(1000),
  appVersion: text(40).nullable(),
  /** Data from other sources can be kept out of AI requests. */
  source: z.enum(['paddleerg', 'file']),
  /** Null for workouts saved before the sport was recorded. */
  sportType: sport.nullable(),
  startedAt: time,
  endedAt: time,
  timeZone: z.string().regex(/^[A-Za-z0-9_+\-/]{1,64}$/).nullable(),
  activeSeconds: amount,
  /**
   * Where distance, strokes, energy and average pace come from.
   * - `session`: counted by the app from Start.
   * - `samples`: worked out again from the changes between samples.
   * - `unverified`: as first saved, and may include metres from before Start or during a pause.
   */
  totalsFrom: z.enum(['session', 'samples', 'unverified']),
  distanceMeters: reading,
  strokeCount: reading,
  energyKcal: reading,
  averagePaceSecondsPer500m: reading,
  bestPaceSecondsPer500m: reading,
  averagePowerWatts: reading,
  bestPowerWatts: reading,
  averageStrokeRateSpm: reading,
  bestStrokeRateSpm: reading,
  heartRateSource: z.enum(['strap', 'watch', 'erg', 'mixed', 'unknown']).nullable(),
  averageHeartRateBpm: reading,
  maxHeartRateBpm: reading,
  /** Share of heart rate readings that were usable, from 0 to 1. */
  heartRateGoodShare: z.number().min(0).max(1).nullable(),
  ergName: text(100).nullable(),
  resistanceLevel: reading,
  /** Name of the structured workout that was followed. */
  plannedName: text(60).nullable(),
});

const count = (min: number, max: number) => z.number().int().min(min).max(max);

const stepEnd = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('time'), seconds: count(1, 14_400) }),
  z.strictObject({ type: z.literal('distance'), meters: count(1, 100_000) }),
  z.strictObject({ type: z.literal('strokes'), count: count(1, 20_000) }),
  z.strictObject({ type: z.literal('manual') }),
]);

const stepTarget = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('pace'), secondsPer500m: count(60, 900) }),
  z.strictObject({ type: z.literal('power'), watts: count(1, 2_000) }),
  z.strictObject({ type: z.literal('strokeRate'), spm: count(5, 200) }),
]);

const stepKind = z.enum(['paddle', 'rest']);

const metricRange = z.strictObject({
  lo: z.number().min(0).max(10000),
  hi: z.number().min(0).max(10000),
});
const effortTargets = z.strictObject({
  pace: metricRange,
  planPace: z.number().min(60).max(900),
  power: metricRange.nullable(),
  spm: metricRange.nullable(),
});

/** Matches version 1 of the structured workout format in the client. */
export const structuredWorkout = z.strictObject({
  version: z.literal(1),
  id: text(64),
  name: text(60),
  blocks: list(
    z.strictObject({
      repeat: count(1, 99),
      steps: list(
        z.strictObject({ kind: stepKind, end: stepEnd, target: stepTarget.nullable() }),
        1,
        20
      ),
    }),
    1,
    50
  ),
  skipLastRest: z.boolean(),
  coaching: z
    .strictObject({
      sport: z.enum(['StandUpPaddling', 'Rowing', 'Canoeing', 'Kayaking']),
      test: z.enum(['standard', 'beginner']).optional(),
      retest: z.boolean().optional(),
      efforts: list(z.enum(['easy', 'steady', 'threshold', 'hard', 'rest']), 0, 1000).optional(),
      targets: z
        .strictObject({
          easy: effortTargets.optional(),
          steady: effortTargets.optional(),
          threshold: effortTargets.optional(),
          hard: effortTargets.optional(),
        })
        .optional(),
    })
    .optional(),
});

const stepResult = z.strictObject({
  index: count(0, 500),
  blockIndex: count(0, 50),
  stepIndex: count(0, 20),
  round: count(1, 99),
  kind: stepKind,
  outcome: z.enum(['completed', 'skipped', 'stopped']),
  seconds: amount,
  meters: amount,
  strokes: amount,
  averagePaceSecondsPer500m: reading,
  averageHeartRateBpm: reading,
  maxHeartRateBpm: reading,
});

const detail = z.strictObject({
  pauses: list(z.strictObject({ startedAt: time, endedAt: time }), 0, 2000),
  structured: z
    .strictObject({ workout: structuredWorkout, steps: list(stepResult, 0, 500) })
    .nullable(),
  /** Heart rate zones and targets in use at the time. */
  bands: versionedJson(8192).nullable(),
});

const editable = {
  sportType: sport,
  effortRating: effort.nullable(),
  notes: text(2000).nullable(),
  excludedFromBands: z.boolean(),
  /** Best efforts, time in each band and session load. Version 2 stores all three. Can be rebuilt from the samples. */
  calculated: versionedJson(8192).nullable(),
};

export const workoutUpload = z.strictObject({
  summary,
  effortRating: editable.effortRating,
  notes: editable.notes,
  excludedFromBands: editable.excludedFromBands,
  calculated: editable.calculated,
  detail,
  sampleCount: count(0, ACCOUNT_LIMITS.samplesPerWorkout),
});

export const workoutChanges = z
  .strictObject(editable)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Must change at least one field');

const column = list(reading, 1, SAMPLES_PER_CHUNK);
const readingColumns = Object.fromEntries(
  Object.keys(SAMPLE_COLUMNS)
    .filter((name) => name !== 't')
    .map((name) => [name, column.optional()])
) as Record<Exclude<SampleColumn, 't'>, z.ZodOptional<typeof column>>;

const uploadId = z.uuid();

export const samplesUpload = z.strictObject({
  uploadId,
  samples: z
    .strictObject({ t: list(time, 1, SAMPLES_PER_CHUNK), ...readingColumns })
    .refine(
      (s) => Object.values(s).every((values) => !values || values.length === s.t.length),
      'Every column must have the same length'
    ),
});

export const completeUpload = z.strictObject({ uploadId });
export const deleteEverything = z.strictObject({ confirm: z.literal('delete-all-my-data') });

export const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(25),
  cursor: z
    .string()
    .regex(/^\d{13}\.[A-Za-z0-9_-]{8,64}$/)
    .optional(),
});

export type WorkoutUpload = z.infer<typeof workoutUpload>;
export type WorkoutChanges = z.infer<typeof workoutChanges>;

const versioned = z.strictObject({
  version: z.number().int().nonnegative().nullable().optional(),
});

export const settingsBody = versioned.extend({
  shareOnSave: z.boolean().optional(),
  stravaSportType: z.string().min(1).max(64).optional(),
  coachingAiDisclaimerAccepted: z.boolean().optional(),
});

export const profileBody = versioned.extend({
  profile: z.unknown(),
  bands: z.unknown().optional(),
  hrZones: z.unknown().optional(),
});

export const layoutBody = versioned.extend({
  tileIds: z.array(z.string().min(1).max(64)),
});

export const trainingBody = versioned.extend({
  bands: z.unknown(),
  since: z.unknown().optional(),
  applied: z.unknown().optional(),
  asking: z.unknown().optional(),
  owner: z.string().nullable().optional(),
  others: z.unknown().optional(),
});

export const bandChangeBody = versioned.extend({
  kind: z.string().min(1).max(32),
  at: z.number().int().positive(),
  change: z.unknown(),
});

const libraryAi = z.strictObject({
  draft: z.unknown(),
  edited: z.boolean(),
  thresholdPaceSecondsPer500m: z.number().min(60).max(900).nullable(),
});

export const libraryWorkoutBody = versioned.extend({
  workout: z.unknown(),
  ai: libraryAi.nullable().optional(),
});

export const stravaUploadBody = z.strictObject({
  tcx: z.string().min(1).max(5_000_000),
  name: z.string().min(1).max(256).optional(),
});
