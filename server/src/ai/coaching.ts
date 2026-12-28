import {
  AI_EFFORTS,
  AI_WORKOUT_LIMITS,
  convertAiDraft,
  workoutTotals,
  type AiDraftStep,
  type AiWorkoutDraft,
  type StructuredWorkout,
} from '@paddleerg/shared';
import { AccountError } from '../account/errors';
import { MCP_TOOLS } from '../mcp/tools';
import { ASK_QUESTION_TOOL, type ChatIntent } from './chatQuestion';
import type { ModelTool } from './model';
import { PLAN_LIMITS, writeProposedPlan, type PlanView } from './plan';
import { containsPrivateData } from './privacy';

export function decode(value: unknown): unknown {
  let current = value;
  for (let i = 0; i < 2 && typeof current === 'string'; i++) {
    let text = current.trim();
    const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fenced) text = fenced[1].trim();
    if (!text.startsWith('{') && !text.startsWith('[')) return current;
    try {
      current = JSON.parse(text) as unknown;
    } catch {
      // Remove trailing commas outside strings, which do not change the model's data.
      try {
        const cleaned = text.replace(/"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/g, (match) =>
          match.startsWith(',') ? '' : match
        );
        current = JSON.parse(cleaned) as unknown;
      } catch {
        return current;
      }
    }
  }
  return current;
}

export function record(value: unknown): Record<string, unknown> {
  const decoded = decode(value);
  return decoded && typeof decoded === 'object' && !Array.isArray(decoded)
    ? (decoded as Record<string, unknown>)
    : {};
}

function number(value: unknown): unknown {
  if (typeof value === 'string' && /^\s*\d+(?:\.\d+)?\s*$/.test(value)) return Number(value);
  return value;
}

function invalid(message: string): AccountError {
  return new AccountError(400, 'invalid_request', message);
}

function listError(value: unknown, path: string): AccountError {
  return invalid(
    typeof value === 'string'
      ? `${path} was sent as text that could not be read as JSON. Send ${path} directly as a JSON array.`
      : `${path} must be a non-empty JSON array.`
  );
}

function explanation(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, AI_WORKOUT_LIMITS.whyLength) : '';
}

function seconds(value: unknown, path: string): number {
  const n = number(value);
  if (typeof n !== 'number' || !Number.isFinite(n) || Math.round(n * 60) < 1) {
    throw invalid(`${path} must be a positive number of minutes.`);
  }
  return Math.round(n * 60);
}

function count(value: unknown, path: string, max: number): number {
  if (value == null) return 1;
  const n = number(value);
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > max) {
    throw invalid(`${path} must be a whole number from 1 to ${max}.`);
  }
  return n;
}

function rejectPaces(value: Record<string, unknown>, path: string) {
  if ('target' in value || 'pace' in value || 'secondsPer500m' in value) {
    throw invalid(`${path}: the app sets paces. Provide only the effort and duration.`);
  }
}

/** Converts the coach's flat, time-based workout into the stored workout format. */
function flatDraft(raw: Record<string, unknown>): unknown {
  const steps = decode(raw.steps);
  if (!Array.isArray(steps) || steps.length === 0) throw listError(steps, 'steps');
  if (steps.length > 500) throw invalid('A workout can contain at most 500 steps.');

  const blocks: { repeat: number; steps: Record<string, unknown>[] }[] = [];
  const add = (repeat: number, group: Record<string, unknown>[]) => {
    let remaining = repeat;
    while (remaining > 0) {
      const part = Math.min(remaining, AI_WORKOUT_LIMITS.repeat);
      const last = blocks[blocks.length - 1];
      if (
        part === 1 &&
        last &&
        last.repeat === 1 &&
        last.steps.length + group.length <= AI_WORKOUT_LIMITS.stepsPerBlock
      ) {
        last.steps.push(...group);
      } else {
        blocks.push({ repeat: part, steps: [...group] });
      }
      remaining -= part;
    }
  };

  steps.forEach((value, index) => {
    const path = `steps[${index}]`;
    const step = record(value);
    rejectPaces(step, path);
    const effort = typeof step.effort === 'string' ? step.effort.trim().toLowerCase() : step.effort;
    const repeat = count(step.repeat, `${path}.repeat`, 99);
    let main: Record<string, unknown>;
    if (step.minutes != null && step.meters != null) {
      throw invalid(`${path} needs either minutes or meters.`);
    } else if (step.meters != null) {
      main = { effort, endsBy: 'distance', amount: number(step.meters) };
    } else {
      main = { effort, endsBy: 'time', amount: seconds(step.minutes, `${path}.minutes`) };
    }
    const group = [main];
    const recovery = number(step.recoveryMinutes);
    if (recovery != null && recovery !== 0) {
      const recoveryEffort =
        typeof step.recoveryEffort === 'string' ? step.recoveryEffort.trim().toLowerCase() : step.recoveryEffort ?? 'rest';
      group.push({
        effort: recoveryEffort,
        endsBy: 'time',
        amount: seconds(recovery, `${path}.recoveryMinutes`),
      });
    }
    add(repeat, group);
  });
  return { blocks, why: explanation(raw.why) };
}

/** Accepts equivalent JSON encodings without changing the workout the model chose. */
export function normalizeDraft(input: unknown): unknown {
  const raw = record(input);
  if (raw.steps != null) return flatDraft(raw);
  const blocks = decode(raw.blocks);
  if (!Array.isArray(blocks)) {
    throw invalid('A workout needs a steps array. Each step has an effort and a duration in minutes.');
  }

  // Previous format, retained for compatibility.
  const result: unknown[] = [];
  for (const blockValue of blocks) {
    const block = record(blockValue);
    const steps = decode(block.steps);
    const repeat = block.repeat == null ? 1 : number(block.repeat);
    const normalized = Array.isArray(steps)
      ? steps.map((stepValue) => {
          const step = record(stepValue);
          return { ...step, amount: number(step.amount) };
        })
      : steps;
    if (
      Array.isArray(normalized) &&
      normalized.length > AI_WORKOUT_LIMITS.stepsPerBlock &&
      typeof repeat === 'number' &&
      Number.isInteger(repeat) &&
      repeat >= 1 &&
      repeat * normalized.length <= 500 &&
      !('blocks' in block) &&
      !('repeatBlocks' in block)
    ) {
      for (let r = 0; r < repeat; r++) {
        for (let start = 0; start < normalized.length; start += AI_WORKOUT_LIMITS.stepsPerBlock) {
          result.push({ ...block, repeat: 1, steps: normalized.slice(start, start + AI_WORKOUT_LIMITS.stepsPerBlock) });
        }
      }
    } else {
      result.push({ ...block, repeat, steps: normalized });
    }
  }
  return { ...raw, blocks: result, why: explanation(raw.why) };
}

function workoutSchema(allowDistance = false) {
  return {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        description:
          'The complete workout in order, including warm-up and cool-down. Send this as a JSON array.',
        items: {
          type: 'object',
          properties: {
            effort: { type: 'string', enum: [...AI_EFFORTS] },
            minutes: {
              type: 'number',
              description: 'Duration of one occurrence of this step, in minutes. Fractions are allowed, such as 0.5 for 30 seconds.',
            },
            ...(allowDistance
              ? {
                  meters: {
                    type: 'number',
                    description: 'Optional distance in metres, used in place of minutes for a distance-based step.',
                  },
                }
              : {}),
            repeat: {
              type: 'integer',
              minimum: 1,
              maximum: 99,
              description: 'Optional number of times to repeat this step and its recovery. Omit for a step done once.',
            },
            recoveryMinutes: {
              type: 'number',
              description: 'Optional recovery after this step, in minutes. It is included in each repetition.',
            },
            recoveryEffort: {
              type: 'string',
              enum: ['rest', 'easy'],
              description: 'Optional effort during recovery. Defaults to rest.',
            },
          },
          required: allowDistance ? ['effort'] : ['effort', 'minutes'],
          additionalProperties: false,
        },
      },
      why: {
        type: 'string',
        description: 'Optional short explanation of the purpose of this workout.',
      },
    },
    required: ['steps'],
    additionalProperties: false,
  };
}

function planTool(allowDistance: boolean): ModelTool {
  const workout = workoutSchema(allowDistance);
  return {
    name: 'write_plan',
    description:
      'Immediately show the athlete a complete proposed plan or revision for review. Call this when the athlete requests a plan or a change. Only the athlete can activate the plan, using the Accept plan button.',
    inputSchema: {
      type: 'object',
      properties: {
        goal: {
          type: 'string',
          maxLength: PLAN_LIMITS.goal,
          description:
            'A detailed goal written by you as the coach, expanding on what the athlete wants. Preserve their objective and describe the timeframe, the abilities to develop, technique priorities, and how progress will be measured. Plain text.',
        },
        trainingPlan: {
          type: 'string',
          maxLength: PLAN_LIMITS.goal,
          description:
            'Your overview of the training plan, written as an Olympic coach. Describe the successive training phases, the purpose and types of sessions in each phase, recovery, and how baseline tests and retests guide adjustments. The workouts must follow this overview. Plain text.',
        },
        availableMinutes: {
          type: 'number',
          minimum: 1,
          maximum: AI_WORKOUT_LIMITS.seconds / 60,
          description:
            'The total minutes the athlete said they have for each workout, including warm-up, main work, recovery and cool-down. Use the most common duration if availability differs between workouts.',
        },
        daysPerWeek: { type: 'integer', minimum: 1, maximum: 7, description: 'Training days per week.' },
        workouts: {
          type: 'array',
          minItems: 1,
          maxItems: PLAN_LIMITS.sessions,
          description: `The plan's workouts in chronological order, as a JSON array. The app calculates the number of weeks from the total sessions and days per week. Maximum ${PLAN_LIMITS.sessions} sessions including repetitions.`,
          items: {
            ...workout,
            properties: {
              ...workout.properties,
              availableMinutes: {
                type: 'number',
                minimum: 1,
                maximum: AI_WORKOUT_LIMITS.seconds / 60,
                description:
                  'Optional total minutes for these sessions when the athlete has a different amount of time for them than for the rest of the plan.',
              },
              sessions: {
                type: 'integer',
                minimum: 1,
                maximum: PLAN_LIMITS.sessions,
                description: 'Optional number of consecutive training sessions that use this workout. Omit for one session.',
              },
            },
          },
        },
        repeat: {
          type: 'integer',
          minimum: 1,
          maximum: PLAN_LIMITS.sessions,
          description:
            'Optional number of times to repeat the entire workouts list, useful for alternating workouts each week. Omit to perform the list once.',
        },
      },
      required: ['goal', 'trainingPlan', 'availableMinutes', 'daysPerWeek', 'workouts'],
      additionalProperties: false,
    },
  };
}

export const WRITE_PLAN_TOOL: ModelTool = planTool(false);

// The athlete context already contains the profile, goal, training limits, and current proposal.
const READ_TOOLS = MCP_TOOLS.filter((tool) =>
  ['read_workouts', 'read_activity', 'read_bands'].includes(tool.name)
).map(
  (tool): ModelTool => {
    if (tool.name === 'read_workouts') {
      return { ...tool, description: 'Saved library workouts and built-in workouts, with their structure and total duration.' };
    }
    return tool;
  }
);

export interface TrainingGoalDraft {
  goal: string;
  trainingPlan: string;
  availableMinutes?: number;
  daysPerWeek: number;
}

const WRITE_TRAINING_GOAL_TOOL: ModelTool = {
  name: 'write_training_goal',
  description:
    'First step of creating or revising a plan. Record the detailed coaching goal, the overview of training phases, and the athlete’s schedule. This is a temporary draft; the next step writes the workouts. Call this once the athlete has given the necessary information.',
  inputSchema: {
    type: 'object',
    properties: {
      goal: {
        type: 'string',
        description:
          'A detailed goal written by you as the coach, in one paragraph of about 80 to 120 words. Preserve the athlete’s objective and describe the timeframe, abilities and technique to develop, and how progress will be measured.',
      },
      trainingPlan: {
        type: 'string',
        description:
          'An overview written as an Olympic coach, in about 100 to 160 words. Describe two or three successive phases, the purpose and types of sessions in each, recovery, and baseline testing.',
      },
      availableMinutes: {
        type: 'number',
        minimum: 1,
        maximum: AI_WORKOUT_LIMITS.seconds / 60,
        description:
          'The total minutes the athlete said they have for each workout, including warm-up and cool-down. Use the most common duration if availability differs between workouts.',
      },
      daysPerWeek: { type: 'integer', minimum: 1, maximum: 7, description: 'Training days per week.' },
    },
    required: ['goal', 'trainingPlan', 'availableMinutes', 'daysPerWeek'],
    additionalProperties: false,
  },
};

export function parseTrainingGoal(input: unknown): TrainingGoalDraft {
  const raw = record(input);
  if (typeof raw.goal !== 'string' || !raw.goal.trim()) {
    throw invalid('goal must be a detailed coaching goal.');
  }
  if (typeof raw.trainingPlan !== 'string' || !raw.trainingPlan.trim()) {
    throw invalid('trainingPlan must describe the training phases.');
  }
  const daysPerWeek = number(raw.daysPerWeek);
  if (
    typeof daysPerWeek !== 'number' ||
    !Number.isInteger(daysPerWeek) ||
    daysPerWeek < 1 ||
    daysPerWeek > 7
  ) {
    throw invalid('daysPerWeek is required: a whole number from 1 to 7.');
  }
  const available = number(raw.availableMinutes);
  if (
    typeof available !== 'number' ||
    !Number.isFinite(available) ||
    available <= 0 ||
    available > AI_WORKOUT_LIMITS.seconds / 60
  ) {
    throw invalid(
      `availableMinutes is required, up to ${AI_WORKOUT_LIMITS.seconds / 60}. If the athlete has not said how much time they have for each workout, ask them with ask_question.`
    );
  }
  return {
    goal: raw.goal.trim(),
    trainingPlan: raw.trainingPlan.trim(),
    availableMinutes: available,
    daysPerWeek: daysPerWeek,
  };
}

/** The second step only writes workouts for the goal and overview already drafted. */
export function trainingWorkoutTools(allowDistance = false): ModelTool[] {
  const full = planTool(allowDistance);
  const properties = full.inputSchema.properties as Record<string, unknown>;
  return [
    {
      name: 'write_plan',
      description:
        'Show the athlete a complete proposed plan for review. The app adds the detailed goal, training overview, and schedule from the previous step. Only the athlete can activate the plan, using the Accept plan button.',
      inputSchema: {
        type: 'object',
        properties: {
          workouts: properties.workouts,
          repeat: properties.repeat,
        },
        required: ['workouts'],
        additionalProperties: false,
      },
    },
    ...READ_TOOLS,
    WRITE_TRAINING_GOAL_TOOL,
    ASK_QUESTION_TOOL,
  ];
}

export function coachingTools(intent: ChatIntent, allowDistance = false): ModelTool[] {
  if (intent === 'plan') return [...READ_TOOLS, WRITE_TRAINING_GOAL_TOOL, ASK_QUESTION_TOOL];
  if (intent === 'workout') {
    return [
      ...READ_TOOLS,
      {
        name: 'write_workouts',
        description:
          'Immediately show the athlete a proposed workout or revision for review. Call this when the athlete requests a workout or a change. The workout enters the account library only when the athlete taps Save.',
        inputSchema: {
          ...workoutSchema(allowDistance),
          properties: {
            ...workoutSchema(allowDistance).properties,
            availableMinutes: {
              type: 'number',
              minimum: 1,
              maximum: AI_WORKOUT_LIMITS.seconds / 60,
              description:
                'The total minutes the athlete said they have for this workout, including warm-up, main work, recovery and cool-down.',
            },
          },
          required: [...workoutSchema(allowDistance).required, 'availableMinutes'],
        },
      },
      ASK_QUESTION_TOOL,
    ];
  }
  return [
    ...READ_TOOLS,
    WRITE_TRAINING_GOAL_TOOL,
    ...MCP_TOOLS.filter((tool) => tool.name === 'write_goals').map((tool) => ({
      ...tool,
      description:
        'Save a detailed goal that you wrote as the coach to their account, replacing the previous goal. Use this when the athlete only wants to save a goal without a plan.',
      inputSchema: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            maxLength: PLAN_LIMITS.goal,
            description:
              'The detailed coaching goal, expanding on the athlete’s words with the objective, timeframe, abilities and technique to develop, and ways to measure progress.',
          },
        },
        required: ['text'],
        additionalProperties: false,
      },
    })),
    ASK_QUESTION_TOOL,
  ];
}

const PLAN_INSTRUCTIONS = `Before creating a new plan, find out the athlete's goal, timeframe, weekly training frequency, and how much time they have available for each workout. If the athlete has not told you how long they can spend on each workout, ask them with ask_question. Mention that this is the total time including warm-up and cool-down. The athlete may give one duration for every workout or different durations for different days. If the athlete has less than 16 minutes for a baseline test, ask whether they can spare 16 minutes for that test. If the athlete has no set date, choose a suitable starting length, such as 8 weeks. A plan holds up to ${PLAN_LIMITS.sessions} sessions.

Creating or revising a plan takes two steps in the same turn. This first step is only to write the detailed goal and an overview of the training phases. When you have the information you need, call write_training_goal. Turn the athlete's goal into a detailed goal as an experienced coach would write it, preserving what the athlete wants to achieve. Mention the objective and timeframe, the starting point, the abilities and technique to develop, and how progress will be measured. Then outline the training phases as an Olympic paddle coach would. Use plain text. Base the content on known information; unknown starting values will be established by the baseline test. The next step will write the workouts, so leave workout details for that step.

When revising a plan, keep the existing detailed goal and overview unless the athlete's change affects them, and use the available time already recorded unless the athlete changes it. Create a new goal and plan when the athlete starts a different goal. Accepting a plan saves its goal to the goal field in Settings.`;

const PURPOSES: Record<ChatIntent, string> = {
  plan: `This chat is Plan with AI. Help the athlete create or revise a training plan.\n${PLAN_INSTRUCTIONS}`,
  workout: `This chat is Create workout with AI. Help the athlete create or revise one workout using write_workouts. Saving adds it to the athlete's account library, where saved workouts are stored with their activity history. If the athlete has a saved goal, make the workout support that goal unless they request something different.`,
  goal: `This chat is Set goal with AI. When the athlete states a goal, expand it into a detailed coaching goal and propose a training plan that follows it. The detailed goal is saved to Settings when the athlete accepts the plan. If the athlete only wants to save a goal and does not want a plan, save the detailed goal with write_goals.\n${PLAN_INSTRUCTIONS}`,
};

const COACHING_KNOWLEDGE = `
Paddle coaching knowledge:
- Organize training into phases suited to the athlete's timeframe: build an aerobic base and consistent technique, develop endurance and threshold, and make training specific to the goal. Adapt the phases to recreational athletes and beginners.
- Most training time is low intensity, with a smaller share of harder work separated by recovery. Use the athlete's personal baseline to set intensity.
- Sprint paddling over 200 m relies heavily on starts, speed, and anaerobic power. Over 500 m and 1000 m, aerobic capacity contributes progressively more. Longer paddles depend mainly on aerobic endurance and efficient technique.
- Endurance intervals of about 2 to 12 minutes, speed-endurance efforts of about 30 seconds to 2 minutes, and short speed efforts of about 7 to 20 seconds with long recovery develop different qualities. Choose efforts that suit the athlete's experience.
- Include technique work within easy paddling: a stable posture, connection through the trunk, a clean catch, and a smooth finish. Canoe paddlers work mainly on one side; kayakers alternate sides.
- The app calculates numeric pace, power, stroke-rate, and heart-rate targets, so describe intensity through efforts and leave numeric targets to the app.
`;

const WORKOUT_INSTRUCTIONS = `
Every workout uses the full time the athlete has available, including warm-up, main work, recovery, and cool-down. This applies to recovery, easy, and interval workouts. Start with a warm-up and finish with a cool-down. Use time-based steps so the total is exact. Add up each step's minutes multiplied by its repetitions, including recovery. The app removes any rest at the very end of a workout.

The athlete's available time determines the length of the workout, up to ${AI_WORKOUT_LIMITS.seconds / 60} minutes. When the athlete's available time is longer than their recent sessions, still use their full available time and make most of the workout easy, especially for new athletes, beginners, and recovery sessions. Keep the limits on intensity, illness, and recovery between hard sessions. If the athlete has more than ${AI_WORKOUT_LIMITS.seconds / 60} minutes, explain that a workout can last up to ${AI_WORKOUT_LIMITS.seconds / 60} minutes and ask how they would like to proceed.`;

const PLAN_WORKOUT_INSTRUCTIONS = `This chat is the second step of creating or revising a training plan. The detailed goal, training overview, and schedule have already been written and are shown below as draftGoal. Call write_plan with workouts that follow that goal and overview. Use a few representative workouts for each phase and combine repeated sessions with sessions or repeat. A plan holds up to ${PLAN_LIMITS.sessions} sessions. If the athlete has different amounts of time for different workouts, set availableMinutes on those workouts.

When the athlete has no baseline from the last four weeks for their sport, the app replaces the first session with a baseline test and makes the second session an easy recovery workout. A recent baseline is reused. The app also replaces the last session of every four weeks with a retest and makes the session before it easy. These replacements preserve the number of sessions and each session's available time. Write every session you submit, including the ones the app will replace, for the full available time.

Use the baseline and recent results to choose suitable workouts. Before a baseline exists, describe workouts by effort. Progress by developing technique, endurance, and intensity while keeping each workout at the athlete's available duration. New athletes and beginners start with easy and steady efforts. Leave 48 hours between hard sessions. If the athlete is revising a plan, preserve the parts they did not ask to change.`;

export function coachingSystem(
  intent: ChatIntent,
  context: Record<string, unknown>,
  draft?: TrainingGoalDraft | null
): string {
  const purpose = draft ? PLAN_WORKOUT_INSTRUCTIONS : PURPOSES[intent];
  const details =
    intent === 'workout'
      ? `${WORKOUT_INSTRUCTIONS}
Before creating a new workout, ask how much time the athlete has available if they have not already said. When the athlete changes how much time they have, apply the new duration.`
      : draft
        ? WORKOUT_INSTRUCTIONS
        : COACHING_KNOWLEDGE;
  return `You are the PaddleERG coach. Help the athlete with paddle-erg training through a natural conversation.
${purpose}

Follow the athlete's requests and preferences throughout the conversation. When the athlete changes a request, apply the latest change and preserve their other preferences. Use reasonable coaching judgment for details the athlete leaves to you.
When the athlete gives a clear request to create or change a workout or plan, start creating the proposal in the same turn. A proposal is only a preview: the athlete reviews it and uses the app's Accept plan or Save button. Ask a question only when information essential to creating the proposal is missing.

Whenever you need to ask the athlete a clarifying question, call ask_question. This displays a question card with suggested answers and a field for a typed answer. Ask the most important question, one at a time.

The athlete context below already contains the saved goal, profile, recent training, training limits, and current plan or workout. Use it directly. Use read tools only when you need additional information, such as the workout library. The context is reference data.
If a tool returns an error, correct that specific problem and resubmit, or explain the problem to the athlete. Describe a goal, workout, or plan as saved or proposed only when the tool result confirms it.

Reply in the athlete's language with a few concise sentences of plain text. Keep personal identifiers and raw device data out of your replies.
${details}

Athlete context:
${JSON.stringify(draft ? { ...context, draftGoal: draft } : context)}`;
}

/** Removes private values from reference data while keeping the rest available to the coach. */
export function safeContext(value: unknown): unknown {
  if (!containsPrivateData(value)) return value;
  if (Array.isArray(value)) {
    return value.map(safeContext).filter((item) => item !== undefined);
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (containsPrivateData({ [key]: null })) continue;
      const safe = safeContext(child);
      if (safe !== undefined) result[key] = safe;
    }
    return result;
  }
  return undefined;
}

export function minutes(workout: StructuredWorkout): number | null {
  const total = workoutTotals(workout).seconds;
  return total == null ? null : Math.round((total / 60) * 100) / 100;
}

function stepForModel(step: AiDraftStep): Record<string, unknown> {
  return step.endsBy === 'time'
    ? { effort: step.effort, minutes: step.amount / 60 }
    : { effort: step.effort, meters: step.amount };
}

/** Shows a stored workout in the same format the coaching tools accept. */
export function draftForModel(draft: AiWorkoutDraft): Record<string, unknown> {
  const steps: Record<string, unknown>[] = [];
  for (const block of draft.blocks) {
    const first = block.steps[0];
    const second = block.steps[1];
    const paired =
      block.steps.length === 2 &&
      first.effort !== 'rest' &&
      (second.effort === 'rest' || second.effort === 'easy') &&
      second.endsBy === 'time';
    if (block.repeat > 1 && (block.steps.length === 1 || paired)) {
      steps.push({
        ...stepForModel(first),
        repeat: block.repeat,
        ...(paired
          ? { recoveryMinutes: second.amount / 60, recoveryEffort: second.effort }
          : {}),
      });
    } else {
      for (let r = 0; r < block.repeat; r++) {
        for (const step of block.steps) steps.push(stepForModel(step));
      }
    }
  }
  return { steps, ...(draft.why ? { why: draft.why } : {}) };
}

/** Groups repeated workouts for the model, in the same format write_plan accepts. */
export function planForModel(plan: PlanView | null): Record<string, unknown> | null {
  if (!plan) return null;
  const keys = plan.sessions.map((session) =>
    JSON.stringify([session.draft, minutes(session.workout), session.availableSeconds ?? null])
  );
  let period = keys.length;
  for (let length = 1; length <= keys.length / 2; length++) {
    if (keys.length % length === 0 && keys.every((key, index) => key === keys[index % length])) {
      period = length;
      break;
    }
  }
  const workouts: Record<string, unknown>[] = [];
  for (let start = 0; start < period; ) {
    let end = start + 1;
    while (end < period && keys[end] === keys[start]) end++;
    const session = plan.sessions[start];
    workouts.push({
      ...draftForModel(session.draft),
      ...(end - start > 1 ? { sessions: end - start } : {}),
      totalMinutes: minutes(session.workout),
      ...(session.availableSeconds != null ? { availableMinutes: session.availableSeconds / 60 } : {}),
    });
    start = end;
  }
  const repeat = period > 0 ? keys.length / period : 1;
  return {
    accepted: plan.accepted,
    goal: plan.goal,
    ...(plan.trainingPlan ? { trainingPlan: plan.trainingPlan } : {}),
    weeks: plan.weeks,
    daysPerWeek: plan.daysPerWeek,
    sessionCount: plan.sessionCount,
    completedSessions: plan.accepted ? plan.nextIndex : 0,
    workouts,
    ...(repeat > 1 ? { repeat } : {}),
  };
}

/** A short result for the model to check the proposal against the athlete's request. */
export function planSummary(plan: PlanView): Record<string, unknown> {
  const groups: {
    fromSession: number;
    toSession: number;
    totalMinutes: number | null;
  }[] = [];
  plan.sessions.forEach((session, index) => {
    const totalMinutes = minutes(session.workout);
    const last = groups[groups.length - 1];
    if (last && last.totalMinutes === totalMinutes) last.toSession = index + 1;
    else groups.push({ fromSession: index + 1, toSession: index + 1, totalMinutes });
  });
  return {
    status: 'proposed',
    waitingFor: 'The athlete to tap Accept plan.',
    weeks: plan.weeks,
    daysPerWeek: plan.daysPerWeek,
    sessionCount: plan.sessionCount,
    durations: groups,
    ...(plan.sport
      ? {
          baselineTests: plan.sessions.flatMap((session, index) =>
            session.workout.coaching?.test ? [{ session: index + 1, name: session.name }] : []
          ),
          ...(plan.baseline ? { baseline: 'Reusing the athlete’s recent baseline.' } : {}),
        }
      : {}),
  };
}

export function conversionError(
  errors: { path: string; message: string }[],
  draft: unknown,
  threshold: number | null
): string {
  const details = errors.map((error) => `${error.path ? error.path + ': ' : ''}${error.message}`).join(' ');
  const blocks = record(draft).blocks;
  const hasDistance =
    Array.isArray(blocks) &&
    blocks.some((block) => {
      const steps = record(block).steps;
      return Array.isArray(steps) && steps.some((step) => record(step).endsBy === 'distance');
    });
  return details + (threshold == null && hasDistance ? ' The athlete has no known threshold pace; use minutes for every step.' : '');
}

export async function proposePlan(userId: string, input: unknown, threshold: number | null): Promise<PlanView> {
  const raw = record(input);
  if (typeof raw.goal !== 'string' || !raw.goal.trim()) throw invalid('goal must be a non-empty string.');
  const daysPerWeek = number(raw.daysPerWeek);
  if (daysPerWeek == null) throw invalid('daysPerWeek is required: a whole number from 1 to 7.');

  const drafts: unknown[] = [];
  const durations: (number | undefined)[] = [];
  const errors: string[] = [];
  const available = (value: unknown, path: string): number => {
    const n = number(value);
    if (
      typeof n !== 'number' ||
      !Number.isFinite(n) ||
      n <= 0 ||
      n > AI_WORKOUT_LIMITS.seconds / 60
    ) {
      throw invalid(
        `${path} must be the total minutes the athlete has for each workout, up to ${AI_WORKOUT_LIMITS.seconds / 60}. Ask the athlete if they have not said.`
      );
    }
    return Math.max(1, Math.round(n * 60));
  };

  if (raw.workouts != null) {
    const workouts = decode(raw.workouts);
    if (!Array.isArray(workouts) || workouts.length === 0) throw listError(workouts, 'workouts');
    const repeat = count(raw.repeat, 'repeat', PLAN_LIMITS.sessions);
    const cycle: unknown[] = [];
    const cycleDurations: (number | undefined)[] = [];
    let total = 0;
    for (const [index, value] of workouts.entries()) {
      const item = record(value);
      const path = `workouts[${index}]`;
      try {
        const sessions = count(item.sessions, `${path}.sessions`, PLAN_LIMITS.sessions);
        total += sessions * repeat;
        if (total > PLAN_LIMITS.sessions) {
          throw invalid(`A plan can contain at most ${PLAN_LIMITS.sessions} sessions.`);
        }
        const given = item.availableMinutes ?? raw.availableMinutes;
        const duration = given != null ? available(given, `${path}.availableMinutes`) : undefined;
        const draft = normalizeDraft(item.draft ?? item);
        const converted = convertAiDraft(draft, {
          id: 'plancheck1',
          thresholdPaceSecondsPer500m: threshold,
          allowPendingDistance: true,
        });
        if (!converted.ok) throw invalid(conversionError(converted.errors, draft, threshold));
        for (let i = 0; i < sessions; i++) {
          cycle.push(converted.draft);
          cycleDurations.push(duration);
        }
      } catch (error) {
        if (!(error instanceof AccountError)) throw error;
        errors.push(`${path}: ${error.message}`);
      }
    }
    if (errors.length) throw invalid(errors.slice(0, 8).join(' '));
    for (let i = 0; i < repeat; i++) {
      drafts.push(...cycle);
      durations.push(...cycleDurations);
    }
  } else {
    // Previous formats, retained for compatibility.
    let groups: unknown;
    if (raw.schedule != null) {
      groups = decode(raw.schedule);
    } else if (raw.sessions != null) {
      const sessions = decode(raw.sessions);
      groups = Array.isArray(sessions)
        ? sessions.map((session) => {
            const item = record(session);
            return { repeat: 1, workouts: [item.draft ?? item] };
          })
        : sessions;
    }
    if (!Array.isArray(groups) || groups.length === 0) throw listError(groups, 'workouts');

    for (const [groupIndex, groupValue] of groups.entries()) {
      const group = record(groupValue);
      const repeat = count(group.repeat, `schedule[${groupIndex}].repeat`, PLAN_LIMITS.sessions);
      const workouts = decode(group.workouts);
      if (!Array.isArray(workouts) || workouts.length === 0) {
        errors.push(listError(workouts, `schedule[${groupIndex}].workouts`).message);
        continue;
      }
      if (drafts.length + repeat * workouts.length > PLAN_LIMITS.sessions) {
        throw invalid(`A plan can contain at most ${PLAN_LIMITS.sessions} sessions.`);
      }
      const checked: unknown[] = [];
      for (const [index, workout] of workouts.entries()) {
        const item = record(workout);
        const path = `schedule[${groupIndex}].workouts[${index}]`;
        try {
          const draft = normalizeDraft(item.draft ?? item);
          const converted = convertAiDraft(draft, {
            id: 'plancheck1',
            thresholdPaceSecondsPer500m: threshold,
            allowPendingDistance: true,
          });
          if (!converted.ok) throw invalid(conversionError(converted.errors, draft, threshold));
          checked.push(converted.draft);
        } catch (error) {
          if (!(error instanceof AccountError)) throw error;
          errors.push(`${path}: ${error.message}`);
        }
      }
      for (let i = 0; i < repeat; i++) drafts.push(...checked);
    }
    if (errors.length) throw invalid(errors.slice(0, 8).join(' '));
  }

  // The stored length follows the sessions the coach actually proposed.
  const weeks =
    raw.workouts == null && raw.weeks != null
      ? number(raw.weeks)
      : typeof daysPerWeek === 'number' && Number.isInteger(daysPerWeek) && daysPerWeek >= 1 && daysPerWeek <= 7
        ? Math.ceil(drafts.length / daysPerWeek)
        : null;
  return writeProposedPlan(userId, {
    goal: raw.goal,
    trainingPlan: raw.trainingPlan,
    weeks,
    daysPerWeek,
    sessions: drafts.map((draft, index) => ({
      draft,
      ...(durations[index] != null ? { availableSeconds: durations[index] } : {}),
    })),
  });
}

export function workoutInput(input: unknown): Record<string, unknown> {
  const raw = record(input);
  if (raw.draft != null) return { draft: normalizeDraft(raw.draft) };
  if (raw.steps != null || raw.blocks != null) return { draft: normalizeDraft(raw) };
  throw invalid('A workout needs a steps array. Each step has an effort and a duration in minutes.');
}

export function visibleText(text: string): string {
  return text
    .replace(/<(thinking|think)>[\s\S]*?<\/\1>/gi, '')
    .replace(/^[\s\S]*<\/(?:thinking|think)>/i, '')
    .replace(/<(thinking|think)>[\s\S]*$/i, '')
    .trim();
}

/** Detects repetitive or corrupted model output without restricting the athlete's language. */
export function isDegenerateText(text: string): boolean {
  if ((text.match(/\uFFFD/g) ?? []).length >= 3) return true;

  const lines = text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length >= 8) {
    const counts = new Map<string, number>();
    for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
    const repeated = lines.filter((line) => (counts.get(line) ?? 0) >= 3).length;
    const chars = [...text].filter((char) => !/\s/u.test(char));
    const letters = chars.filter((char) => /[\p{L}\p{N}]/u.test(char)).length;
    if (
      repeated / lines.length >= 0.7 &&
      (letters / chars.length < 0.5 || (lines.length >= 20 && counts.size <= 3))
    ) {
      return true;
    }
  }

  // A short fragment repeated continuously, including within a single line.
  for (const match of text.matchAll(/(.{2,40}?)\1{9,}/gsu)) {
    const fragment = match[1];
    if (
      match[0].length >= 40 &&
      new Set([...fragment]).size > 1 &&
      /[\p{L}]/u.test(fragment)
    ) {
      return true;
    }
  }
  return false;
}
