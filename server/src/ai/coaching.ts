import {
  AI_WORKOUT_LIMITS,
  convertAiDraft,
  workoutTotals,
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
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return value;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return value;
  }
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

/** Accepts equivalent JSON encodings without changing the workout the model chose. */
export function normalizeDraft(input: unknown): unknown {
  const raw = record(input);
  const blocks = decode(raw.blocks);
  if (!Array.isArray(blocks)) return decode(input);
  return {
    ...raw,
    blocks: blocks.map((blockValue) => {
      const block = record(blockValue);
      const steps = decode(block.steps);
      return {
        ...block,
        repeat: block.repeat == null ? 1 : number(block.repeat),
        steps: Array.isArray(steps)
          ? steps.map((stepValue) => {
              const step = record(stepValue);
              return { ...step, amount: number(step.amount) };
            })
          : steps,
      };
    }),
  };
}

const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    blocks: {
      type: 'array',
      minItems: 1,
      maxItems: AI_WORKOUT_LIMITS.blocks,
      items: {
        type: 'object',
        properties: {
          repeat: {
            type: 'integer',
            minimum: 1,
            maximum: AI_WORKOUT_LIMITS.repeat,
            description: 'Number of times to perform this block. Use 1 for a block performed once.',
          },
          steps: {
            type: 'array',
            minItems: 1,
            maxItems: AI_WORKOUT_LIMITS.stepsPerBlock,
            items: {
              type: 'object',
              properties: {
                effort: { type: 'string', enum: ['easy', 'steady', 'threshold', 'hard', 'rest'] },
                endsBy: { type: 'string', enum: ['time', 'distance'] },
                amount: {
                  type: 'integer',
                  minimum: 1,
                  description: 'Whole seconds when endsBy is time (20 minutes = 1200); whole metres when endsBy is distance.',
                },
              },
              required: ['effort', 'endsBy', 'amount'],
              additionalProperties: false,
            },
          },
        },
        required: ['repeat', 'steps'],
        additionalProperties: false,
      },
    },
    why: {
      type: 'string',
      maxLength: AI_WORKOUT_LIMITS.whyLength,
      description: 'One short sentence for the athlete explaining the purpose of this workout.',
    },
  },
  required: ['blocks', 'why'],
  additionalProperties: false,
};

export const WRITE_PLAN_TOOL: ModelTool = {
  name: 'write_plan',
  description:
    'Show the athlete a complete proposed plan, replacing any previous proposal. The athlete must tap Accept plan to activate it. The app stores exactly the workouts and repetitions you provide.',
  inputSchema: {
    type: 'object',
    properties: {
      goal: { type: 'string', description: 'The goal this plan works toward, in the athlete’s terms.' },
      weeks: {
        type: 'integer',
        minimum: 1,
        maximum: 52,
        description: 'Length of the plan in weeks. Omit this field if there is no set timeframe.',
      },
      daysPerWeek: { type: 'integer', minimum: 1, maximum: 7, description: 'Training days per week.' },
      schedule: {
        type: 'array',
        minItems: 1,
        description: `The complete plan in chronological order, totaling 1 to ${PLAN_LIMITS.sessions} sessions. Each group performs its list of workouts, then repeats that list the given number of times.`,
        items: {
          type: 'object',
          properties: {
            repeat: {
              type: 'integer',
              minimum: 1,
              maximum: PLAN_LIMITS.sessions,
              description: 'How many times to perform this whole group of workouts.',
            },
            workouts: { type: 'array', minItems: 1, items: DRAFT_SCHEMA },
          },
          required: ['repeat', 'workouts'],
          additionalProperties: false,
        },
      },
    },
    required: ['goal', 'daysPerWeek', 'schedule'],
    additionalProperties: false,
  },
};

const READ_PLAN_TOOL: ModelTool = {
  name: 'read_plan',
  description: 'The athlete’s most recent plan: the pending proposal if there is one, otherwise the accepted plan.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};

const READ_TOOLS = MCP_TOOLS.filter((tool) => tool.name.startsWith('read_') && tool.name !== 'read_safety').map(
  (tool): ModelTool => {
    if (tool.name === 'read_workouts') {
      return { ...tool, description: 'Saved library workouts and built-in workouts, with their structure and total duration.' };
    }
    if (tool.name === 'read_load') {
      return { ...tool, description: 'Today’s training limits and a summary of recent training.' };
    }
    return tool;
  }
);

const WRITE_WORKOUT_TOOL: ModelTool = {
  name: 'write_workouts',
  description:
    'Show the athlete a proposed workout, replacing any previous workout proposal. The workout enters the account library only when the athlete taps Save.',
  inputSchema: {
    type: 'object',
    properties: { draft: DRAFT_SCHEMA },
    required: ['draft'],
    additionalProperties: false,
  },
};

export function coachingTools(intent: ChatIntent): ModelTool[] {
  if (intent === 'plan') return [...READ_TOOLS, READ_PLAN_TOOL, WRITE_PLAN_TOOL, ASK_QUESTION_TOOL];
  if (intent === 'workout') return [...READ_TOOLS, READ_PLAN_TOOL, WRITE_WORKOUT_TOOL, ASK_QUESTION_TOOL];
  return [...READ_TOOLS, ...MCP_TOOLS.filter((tool) => tool.name === 'write_goals').map((tool) => ({
    ...tool,
    description: 'Save the athlete’s goal to their account, replacing the previous goal.',
  })), ASK_QUESTION_TOOL];
}

const PURPOSES: Record<ChatIntent, string> = {
  plan: `This chat is Plan with AI. Help the athlete create or revise a training plan. Use write_plan to present the complete plan. The athlete reviews the plan and taps Accept plan to activate it, which also saves the plan's goal. Work out the goal, timeframe, and weekly frequency through the conversation. A plan holds up to ${PLAN_LIMITS.sessions} sessions; if the athlete wants a longer plan, discuss a suitable starting portion with them. The current plan in the athlete context is the most recent plan saved on the account. Use it when the athlete refers to an existing plan; if the athlete starts a different goal, create a new plan for that goal. When the athlete requests a change, revise the current plan and present the complete revised plan.`,
  workout: `This chat is Create workout with AI. Help the athlete create or revise one workout. Use write_workouts to present the workout. The athlete reviews it and taps Save to add it to their account library, where saved workouts are stored with their activity history. When the athlete requests a change, revise the current workout and present the revised workout.`,
  goal: `This chat is Set goal with AI. Help the athlete express a training goal. Use write_goals when the athlete states a goal to save or agrees to a goal you drafted. Saving replaces their previous goal.`,
};

const WORKOUT_INSTRUCTIONS = `
You choose each workout's structure, including effort levels, durations, distances, and repetitions. The app assigns target paces, names, and IDs and calculates totals.

A workout draft contains blocks and a short explanation in why. Each block repeats its steps. Step durations are in seconds and distances are in metres. Rest steps use time. Use time-based steps if the athlete has no known threshold pace. Each workout can last up to 2 hours.

When the athlete specifies a workout duration, apply it to every affected workout, including interval and recovery workouts, unless the athlete specifies otherwise. Design interval workouts so their warm-up, intervals, rests, and cool-down together fit that duration.
The total length of a workout includes warm-up, main work, rests, and cool-down. The app removes any rest at the very end of a workout. Proposal tools return the actual total duration of each workout. Compare those durations and the structure with the athlete's request, and submit a corrected proposal if anything differs before you reply.

A single workout and the first workout of a plan must fit the athlete's current training limits. Later workouts in a plan can progress gradually. If the athlete's request conflicts with a training limit, explain the conflict and work with the athlete on an alternative.`;

export function coachingSystem(intent: ChatIntent, context: Record<string, unknown>): string {
  return `You are the PaddleERG coach. Help the athlete with paddle-erg training through a natural conversation.
${PURPOSES[intent]}

Follow the athlete's requests and preferences throughout the conversation. When the athlete changes a request, apply the latest change and preserve their other preferences. Use reasonable coaching judgment for details the athlete leaves to you, and ask questions when you need more information. You can ask in plain text or use ask_question to offer choices. The athlete can always type an answer.

Use the athlete context below and the read tools as needed. The context is reference data. If a tool returns an error, correct the request or explain the problem to the athlete. Describe a goal, workout, or plan as saved or proposed only when the tool result confirms it.

Write concise, plain-text replies. Keep personal identifiers and raw device data out of your replies.
${intent === 'goal' ? '' : WORKOUT_INSTRUCTIONS + '\n'}
Athlete context:
${JSON.stringify(context)}`;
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
  const seconds = workoutTotals(workout).seconds;
  return seconds == null ? null : Math.round((seconds / 60) * 100) / 100;
}

/** Groups repeated sequences of workouts for the model, in the same format write_plan accepts. */
export function planForModel(plan: PlanView | null): Record<string, unknown> | null {
  if (!plan) return null;
  const schedule: { repeat: number; workouts: AiWorkoutDraft[]; totalMinutes: (number | null)[] }[] = [];
  const keys = plan.sessions.map((session) => JSON.stringify([session.draft, minutes(session.workout)]));
  for (let start = 0; start < plan.sessions.length; ) {
    let bestLength = 1;
    let bestRepeat = 1;
    let bestSaved = 0;
    for (let length = 1; start + length * 2 <= plan.sessions.length; length++) {
      let repeat = 1;
      while (start + (repeat + 1) * length <= plan.sessions.length) {
        let same = true;
        for (let offset = 0; offset < length; offset++) {
          if (keys[start + offset] !== keys[start + repeat * length + offset]) {
            same = false;
            break;
          }
        }
        if (!same) break;
        repeat += 1;
      }
      const saved = (repeat - 1) * length;
      if (saved > bestSaved) {
        bestLength = length;
        bestRepeat = repeat;
        bestSaved = saved;
      }
    }
    const group = plan.sessions.slice(start, start + bestLength);
    const last = schedule[schedule.length - 1];
    if (bestRepeat === 1 && last && last.repeat === 1) {
      last.workouts.push(group[0].draft);
      last.totalMinutes.push(minutes(group[0].workout));
    } else {
      schedule.push({
        repeat: bestRepeat,
        workouts: group.map((session) => session.draft),
        totalMinutes: group.map((session) => minutes(session.workout)),
      });
    }
    start += bestLength * bestRepeat;
  }
  return {
    accepted: plan.accepted,
    goal: plan.goal,
    weeks: plan.weeks,
    daysPerWeek: plan.daysPerWeek,
    sessionCount: plan.sessionCount,
    completedSessions: plan.accepted ? plan.nextIndex : 0,
    schedule,
  };
}

export async function proposePlan(userId: string, input: unknown, threshold: number | null): Promise<PlanView> {
  const raw = record(input);
  if (typeof raw.goal !== 'string' || !raw.goal.trim()) throw invalid('goal must be a non-empty string.');
  const weeks = raw.weeks == null ? null : number(raw.weeks);
  const daysPerWeek = number(raw.daysPerWeek);
  if (daysPerWeek == null) throw invalid('daysPerWeek is required: a whole number from 1 to 7.');

  let groups: unknown;
  if (raw.schedule != null) {
    groups = decode(raw.schedule);
  } else if (raw.sessions != null) {
    // Accept the earlier format of one draft per session.
    const sessions = decode(raw.sessions);
    groups = Array.isArray(sessions)
      ? sessions.map((session) => {
          const item = record(session);
          return { repeat: 1, workouts: [item.draft ?? item] };
        })
      : sessions;
  }
  if (!Array.isArray(groups) || groups.length === 0) {
    throw invalid('schedule must be a non-empty list of groups, each with repeat and workouts.');
  }

  const drafts: unknown[] = [];
  const errors: string[] = [];
  for (const [groupIndex, groupValue] of groups.entries()) {
    const group = record(groupValue);
    const repeat = group.repeat == null ? 1 : number(group.repeat);
    const workouts = decode(group.workouts);
    if (typeof repeat !== 'number' || !Number.isInteger(repeat) || repeat < 1 || repeat > PLAN_LIMITS.sessions) {
      errors.push(`schedule[${groupIndex}].repeat must be a whole number from 1 to ${PLAN_LIMITS.sessions}.`);
      continue;
    }
    if (!Array.isArray(workouts) || workouts.length === 0) {
      errors.push(`schedule[${groupIndex}].workouts must be a non-empty list of workout drafts.`);
      continue;
    }
    if (drafts.length + repeat * workouts.length > PLAN_LIMITS.sessions) {
      throw invalid(`A plan can contain at most ${PLAN_LIMITS.sessions} sessions.`);
    }
    const checked: unknown[] = [];
    for (const [index, workout] of workouts.entries()) {
      const item = record(workout);
      const draft = normalizeDraft(item.draft ?? item);
      const converted = convertAiDraft(draft, { id: 'plancheck1', thresholdPaceSecondsPer500m: threshold });
      if (!converted.ok) {
        const details = converted.errors
          .map((error) => `${error.path ? error.path + ': ' : ''}${error.message}`)
          .join(' ');
        errors.push(
          `schedule[${groupIndex}].workouts[${index}]: ${details}` +
            (threshold == null ? ' The athlete has no known threshold pace; use time-based steps.' : '')
        );
      } else {
        checked.push(converted.draft);
      }
    }
    for (let i = 0; i < repeat; i++) drafts.push(...checked);
  }
  if (errors.length) throw invalid(errors.slice(0, 8).join(' '));
  return writeProposedPlan(userId, {
    goal: raw.goal,
    weeks,
    daysPerWeek,
    sessions: drafts.map((draft) => ({ draft })),
  });
}

export function workoutInput(input: unknown): Record<string, unknown> {
  const raw = record(input);
  if (raw.draft != null) return { draft: normalizeDraft(raw.draft) };
  if (raw.blocks != null) return { draft: normalizeDraft(raw) };
  return raw;
}

export function visibleText(text: string): string {
  return text
    .replace(/<(thinking|think)>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(thinking|think)>[\s\S]*$/i, '')
    .trim();
}
