import { randomUUID } from 'crypto';
import {
  BUILT_IN_WORKOUTS,
  checkLoadLimits,
  convertAiDraft,
  parseWorkout,
  workoutTotals,
  type AiWorkoutDraft,
  type StructuredWorkout,
} from '@paddleerg/shared';
import { AccountError } from '../account/errors';
import {
  getAccountStore,
  libraryKey,
  PROFILE_KEY,
  SETTINGS_KEY,
  TRAINING_KEY,
} from '../account/store';
import { readGoalText, writeGoalText } from '../ai/goalText';
import { readBaselineState } from '../ai/baseline';
import { allBaselineTargets, thresholdPaceOf } from '@paddleerg/shared';
import { ageRangeFromBirthYear } from '../ai/known';
import { assertNoPrivateData } from '../ai/privacy';
import { readSafety } from '../ai/goals';
import { intensityForDraft, loadWorkoutBuildContext } from '../ai/workoutContext';

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpTool[] = [
  {
    name: 'read_activity',
    description:
      'Recent PaddleERG workout summaries: time, distance, pace, heart rate summary, effort, sport, and whether the workout was left out of bands.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_athlete_profile',
    description:
      'Coaching profile with no personal identifiers: age range, gender, fitness level, resting heart rate, maximum heart rate and its source, and the selected sport.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_goals',
    description: 'The free-form goal text.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'write_goals',
    description: 'Replace the free-form goal text.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_workouts',
    description: 'Saved library workouts and the built-in workouts, including structure and totals.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'write_workouts',
    description:
      'Save or update a library workout after the format check and load limits. Code sets paces and names when the input is an AI draft.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        draft: { type: 'object' },
        workout: { type: 'object' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_bands',
    description: 'Finished pace bands, heart rate zones and targets. This tool does not change them.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_load',
    description: "Today's allowed load and a short recent-training summary.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_safety',
    description: 'Whether the safety notice was acknowledged.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function libraryWorkout(data: unknown): { workout: StructuredWorkout; ai: unknown } | null {
  const wrapped = asRecord(data);
  const candidate = wrapped.workout && wrapped.ai ? wrapped.workout : data;
  const parsed = parseWorkout(candidate);
  if (!parsed.ok) return null;
  return { workout: parsed.workout, ai: wrapped.workout && wrapped.ai ? wrapped.ai : null };
}

async function readActivity(userId: string) {
  const listed = await getAccountStore().listWorkouts(userId, 20);
  return listed.workouts
    .filter((workout) => workout.summary.source === 'paddleerg')
    .map((workout) => ({
      startedAt: workout.summary.startedAt,
      activeSeconds: workout.summary.activeSeconds,
      distanceMeters: workout.summary.distanceMeters,
      averagePaceSecondsPer500m: workout.summary.averagePaceSecondsPer500m,
      averageHeartRateBpm: workout.summary.averageHeartRateBpm,
      maxHeartRateBpm: workout.summary.maxHeartRateBpm,
      effortRating: workout.effortRating,
      sport: workout.summary.sportType,
      excludedFromBands: workout.excludedFromBands,
    }));
}

async function readAthleteProfile(userId: string) {
  const store = getAccountStore();
  const [profileDoc, settingsDoc] = await Promise.all([
    store.getJsonDocument(userId, PROFILE_KEY),
    store.getJsonDocument(userId, SETTINGS_KEY),
  ]);
  const data = asRecord(profileDoc?.data);
  const profile = asRecord(data.profile);
  const max = asRecord(profile.maxHeartRate);
  const settings = asRecord(settingsDoc?.data);
  const source = max.source === 'user' || max.source === 'measured' || max.source === 'age' ? max.source : null;
  return {
    ageRange: ageRangeFromBirthYear(profile.birthYear),
    gender: profile.gender === 'female' || profile.gender === 'male' || profile.gender === 'other' ? profile.gender : null,
    fitnessLevel:
      profile.fitnessLevel === 'beginner' ||
      profile.fitnessLevel === 'intermediate' ||
      profile.fitnessLevel === 'advanced'
        ? profile.fitnessLevel
        : null,
    restingHeartRateBpm: typeof profile.restingHeartRateBpm === 'number' ? profile.restingHeartRateBpm : null,
    maxHeartRateBpm: typeof max.bpm === 'number' ? max.bpm : null,
    maxHeartRateSource: source,
    sport: typeof settings.stravaSportType === 'string' ? settings.stravaSportType : null,
  };
}

async function readWorkouts(userId: string) {
  const items = await getAccountStore().listJsonDocuments(userId, 'LIBRARY#');
  const saved = items.flatMap(({ sk, data }) => {
    const parsed = libraryWorkout(data);
    if (!parsed) return [];
    return [
      {
        id: sk.slice('LIBRARY#'.length),
        workout: parsed.workout,
        totals: workoutTotals(parsed.workout),
        ai: parsed.ai,
      },
    ];
  });
  return {
    saved,
    builtIn: BUILT_IN_WORKOUTS.map((entry) => ({
      id: entry.workout.id,
      workout: entry.workout,
      totals: workoutTotals(entry.workout),
      intensity: entry.intensity,
    })),
  };
}

export interface LibraryWorkoutAi {
  draft: AiWorkoutDraft;
  edited: boolean;
  thresholdPaceSecondsPer500m: number | null;
}

export interface PreparedLibraryWorkout {
  workout: StructuredWorkout;
  ai: LibraryWorkoutAi | null;
}

/** Converts a draft or workout and checks load limits. Does not write the library. */
export async function prepareLibraryWorkout(
  userId: string,
  args: Record<string, unknown>,
  options: { athleteChosenDuration?: boolean } = {}
): Promise<PreparedLibraryWorkout> {
  const context = await loadWorkoutBuildContext(userId);
  const id =
    typeof args.id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(args.id) ? args.id : randomUUID().replace(/-/g, '');
  let workout: StructuredWorkout;
  let ai: LibraryWorkoutAi | null = null;
  if (args.draft) {
    const converted = convertAiDraft(args.draft, {
      id,
      thresholdPaceSecondsPer500m: context.load.thresholdPaceSecondsPer500m ?? null,
    });
    if (!converted.ok) {
      throw new AccountError(400, 'invalid_request', converted.errors.map((e) => e.message).join(' '));
    }
    workout = converted.workout;
    ai = {
      draft: converted.draft,
      edited: false,
      thresholdPaceSecondsPer500m: context.load.thresholdPaceSecondsPer500m ?? null,
    };
  } else {
    const parsed = parseWorkout(args.workout);
    if (!parsed.ok) {
      throw new AccountError(400, 'invalid_request', parsed.errors.map((e) => e.message).join(' '));
    }
    workout = { ...parsed.workout, id };
  }
  const load = checkLoadLimits(workout, {
    ...context.load,
    athleteChosenDuration: options.athleteChosenDuration === true,
    intensity: ai ? intensityForDraft(ai.draft, context.load.thresholdPaceSecondsPer500m ?? null) : undefined,
  });
  if (!load.ok) {
    throw new AccountError(400, 'invalid_request', load.violations.map((v) => v.message).join(' '));
  }
  return { workout, ai };
}

/** Writes a prepared workout to the account library. */
export async function persistLibraryWorkout(
  userId: string,
  prepared: PreparedLibraryWorkout
): Promise<{
  id: string;
  workout: StructuredWorkout;
  ai: LibraryWorkoutAi | null;
}> {
  const store = getAccountStore();
  const current = await store.getJsonDocument(userId, libraryKey(prepared.workout.id));
  const stored = prepared.ai ? { workout: prepared.workout, ai: prepared.ai } : prepared.workout;
  await store.putJsonDocument(userId, libraryKey(prepared.workout.id), stored, current?.version ?? null);
  return { id: prepared.workout.id, workout: prepared.workout, ai: prepared.ai };
}

async function writeWorkout(userId: string, args: Record<string, unknown>) {
  return persistLibraryWorkout(userId, await prepareLibraryWorkout(userId, args));
}

async function readBands(userId: string) {
  const store = getAccountStore();
  const [profileDoc, trainingDoc, baselineState] = await Promise.all([
    store.getJsonDocument(userId, PROFILE_KEY),
    store.getJsonDocument(userId, TRAINING_KEY),
    readBaselineState(userId),
  ]);
  const profile = asRecord(profileDoc?.data);
  const training = asRecord(trainingDoc?.data);
  const baselines = Object.values(baselineState.state.baselines).flatMap((baseline) =>
    baseline
      ? [
          {
            sport: baseline.sport,
            test: baseline.protocol,
            thresholdPaceSecondsPer500m: thresholdPaceOf(baseline),
            provisional: baseline.provisional,
            targets: allBaselineTargets(baseline),
          },
        ]
      : []
  );
  return {
    paceBands: training.bands ?? {},
    heartRateZones: profile.hrZones ?? null,
    targets: profile.bands ?? null,
    ...(baselines.length ? { baselines } : {}),
  };
}

export async function callMcpTool(
  userId: string,
  name: string,
  rawArgs: unknown,
  filterPrivate: boolean = true
): Promise<unknown> {
  const args = asRecord(rawArgs);
  let result: unknown;
  switch (name) {
    case 'read_activity':
      result = await readActivity(userId);
      break;
    case 'read_athlete_profile':
      result = await readAthleteProfile(userId);
      break;
    case 'read_goals':
      result = { text: (await readGoalText(userId)).text };
      break;
    case 'write_goals': {
      if (typeof args.text !== 'string') {
        throw new AccountError(400, 'invalid_request', 'Goal text is required');
      }
      const current = await readGoalText(userId);
      result = { text: (await writeGoalText(userId, args.text, current.version)).text };
      break;
    }
    case 'read_workouts':
      result = await readWorkouts(userId);
      break;
    case 'write_workouts':
      result = await writeWorkout(userId, args);
      break;
    case 'read_bands':
      result = await readBands(userId);
      break;
    case 'read_load': {
      const context = await loadWorkoutBuildContext(userId);
      result = { allowedLoad: context.model.allowedLoad, recentTraining: context.model.recentTraining };
      break;
    }
    case 'read_safety':
      result = await readSafety(userId);
      break;
    default:
      throw new AccountError(404, 'not_found', 'Unknown tool');
  }
  if (!filterPrivate) return result;
  try {
    assertNoPrivateData(result);
  } catch {
    throw new AccountError(400, 'invalid_request', 'The tool result included private data');
  }
  return result;
}
