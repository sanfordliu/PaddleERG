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
import { COACHING_KNOWLEDGE } from './coachingKnowledge';
import type { ModelTool } from './model';
import { PLAN_LIMITS, writeProposedPlan, type PlanView } from './plan';
import { containsPrivateData } from './privacy';
import { buildStructuredWorkout, structuredWorkoutSchema } from './structuredWorkout';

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
        // A complete array or object can be followed by extra closing brackets.
        const recovered =
          recoverExtraClosingBrackets(text) ??
          recoverPrematureArrayClosures(text) ??
          recoverMissingFinalClosures(text) ??
          recoverPhaseBoundaries(text) ??
          recoverBracketErrors(text);
        if (recovered !== undefined) {
          current = recovered;
        } else {
          return current;
        }
      }
    }
  }
  return current;
}

/** Repairs bracket mistakes between phases, which are identified by their weeks field. */
function recoverPhaseBoundaries(text: string): unknown {
  if (!text.startsWith('[')) return undefined;
  // Some responses close the list and repeat the phases field before continuing it.
  const joined = text.replace(
    /"(?:\\.|[^"\\])*"|\]\s*,\s*"phases"\s*:\s*\[\s*(?=\{\s*"(?:weeks|startWeek)"\s*:)/g,
    (match) => (match.startsWith('"') ? match : ', ')
  );
  let output = '';
  const stack: string[] = [];
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < joined.length; i++) {
    const char = joined[i];
    if (quoted) {
      output += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '[' || char === '{') {
      if (char === '{' && /^\{\s*"(?:weeks|startWeek)"\s*:/.test(joined.slice(i, i + 40))) {
        // Close the previous phase before starting the next one.
        if (stack.length > 1) {
          const comma = output.match(/,\s*$/);
          if (!comma) return undefined;
          output = output.slice(0, comma.index);
          while (stack.length > 1) output += stack.pop();
          output += ', ';
        }
        if (stack.length === 0) {
          // The outer list was closed before this phase.
          const previous = output.lastIndexOf(']');
          if (previous < 0) return undefined;
          const between = output.slice(previous + 1);
          if (!/^[\s,}]*$/.test(between)) return undefined;
          output = output.slice(0, previous) + ', ';
          stack.push(']');
        }
      }
      stack.push(char === '[' ? ']' : '}');
    } else if (char === ']' || char === '}') {
      if (stack.length === 0 && /^[\]}\s]*$/.test(joined.slice(i))) break;
      if (stack.pop() !== char) return undefined;
    }
    output += char;
  }
  try {
    return JSON.parse(output) as unknown;
  } catch {
    return recoverExtraClosingBrackets(output) ?? recoverMissingFinalClosures(output);
  }
}

/**
 * Repairs mismatched closing brackets in a completed value without changing its contents.
 * A truncated value is left unchanged because its final content may be incomplete.
 */
function recoverBracketErrors(text: string): unknown {
  if (!/[\]}]\s*$/.test(text)) return undefined;
  const stack: string[] = [];
  let output = '';
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      output += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') {
      if (!stack.length && output.trim()) return undefined;
      quoted = true;
      output += char;
      continue;
    }
    if (!stack.length && output.trim()) {
      if (/[\]}\s]/.test(char)) continue;
      return undefined;
    }
    if (char === '[' || char === '{') {
      stack.push(char === '[' ? ']' : '}');
      output += char;
    } else if (char === ']' || char === '}') {
      if (stack[stack.length - 1] === char) {
        stack.pop();
        output += char;
        continue;
      }
      if (!stack.includes(char)) {
        // An extra closing bracket of a type that is no longer open.
        continue;
      }
      // Look ahead: if the remaining closing brackets would close the current level,
      // this bracket may be extra. Otherwise the current levels were left unclosed.
      const following = text.slice(i + 1).match(/^[\s\]}]*/)![0];
      const remaining = following.replace(/\s/g, '');
      const atEnd = i + 1 + following.length >= text.length;
      if (atEnd) {
        // At the end, close every open level that is still inside the matching level.
        while (stack.length && stack[stack.length - 1] !== char) output += stack.pop();
        stack.pop();
        output += char;
      } else if (remaining.includes(stack[stack.length - 1])) {
        // The current level closes later, so this mismatched bracket is redundant.
        continue;
      } else {
        while (stack.length && stack[stack.length - 1] !== char) output += stack.pop();
        stack.pop();
        output += char;
      }
    } else {
      output += char;
    }
  }
  if (quoted) return undefined;
  while (stack.length) output += stack.pop();
  try {
    return JSON.parse(output) as unknown;
  } catch {
    return undefined;
  }
}

/** Supplies closing brackets omitted from the end of an otherwise complete JSON value. */
function recoverMissingFinalClosures(text: string): unknown {
  const suffix = text.match(/[\]}\s]+$/);
  if (!suffix || suffix.index == null) return undefined;
  const prefix = text.slice(0, suffix.index);
  const stack: string[] = [];
  let quoted = false;
  let escaped = false;
  for (const char of prefix) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '[') stack.push(']');
    else if (char === '{') stack.push('}');
    else if (char === ']' || char === '}') {
      if (stack.pop() !== char) return undefined;
    }
  }
  if (quoted || !stack.length) return undefined;
  let output = prefix;
  for (const char of suffix[0]) {
    if (char !== ']' && char !== '}') continue;
    if (!stack.includes(char)) return undefined;
    while (stack[stack.length - 1] !== char) output += stack.pop();
    output += stack.pop();
  }
  while (stack.length) output += stack.pop();
  try {
    return JSON.parse(output) as unknown;
  } catch {
    return undefined;
  }
}

/** Rejoins an array that the model closed too early between its elements. */
function recoverPrematureArrayClosures(text: string): unknown {
  if (!text.startsWith('[')) return undefined;
  let output = '';
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let changed = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      output += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '[' || char === '{') depth++;
    else if (char === ']' || char === '}') {
      depth--;
      if (depth === 0 && char === ']') {
        const continuation = text.slice(i + 1).match(/^[\s\]}]*,\s*\{/);
        if (continuation) {
          depth = 1;
          changed = true;
          // Keep the comma and the following object.
          i = text.indexOf(',', i + 1) - 1;
          continue;
        }
      }
    }
    output += char;
  }
  if (!changed) return undefined;
  try {
    return JSON.parse(output) as unknown;
  } catch {
    return recoverExtraClosingBrackets(output);
  }
}

function recoverExtraClosingBrackets(text: string): unknown {
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '[' || char === '{') depth++;
    else if (char === ']' || char === '}') {
      depth--;
      if (depth === 0) {
        const rest = text.slice(i + 1).trim();
        if (!rest || !/^[\]}\s]+$/.test(rest)) return undefined;
        try {
          return JSON.parse(text.slice(0, i + 1)) as unknown;
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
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
function flatDraft(raw: Record<string, unknown>, fitDuration = false): unknown {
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
    // A group repeats several consecutive steps, such as alternating technique or interval work.
    if (step.steps != null) {
      const inner = decode(step.steps);
      if (!Array.isArray(inner) || inner.length === 0) throw listError(inner, `${path}.steps`);
      if (inner.some((child) => record(child).steps != null)) {
        throw invalid(`${path}: put simple steps inside a repeated group.`);
      }
      const normalized = flatDraft({ steps: inner }, fitDuration) as AiWorkoutDraft;
      const group: Record<string, unknown>[] = [];
      for (const block of normalized.blocks) {
        for (let r = 0; r < block.repeat; r++) {
          for (const child of block.steps) group.push({ ...child });
          if (group.length > 500) throw invalid('A workout can contain at most 500 steps.');
        }
      }
      const recovery = number(step.recoveryMinutes);
      if (recovery != null && recovery !== 0) {
        group.push({
          effort:
            typeof step.recoveryEffort === 'string'
              ? step.recoveryEffort.trim().toLowerCase()
              : step.recoveryEffort ?? 'rest',
          endsBy: 'time',
          amount: seconds(recovery, `${path}.recoveryMinutes`),
        });
      }
      if (group.length === 0) return;
      if (group.length <= AI_WORKOUT_LIMITS.stepsPerBlock) {
        add(repeat, group);
      } else {
        if (group.length * repeat > 500) throw invalid('A workout can contain at most 500 steps.');
        for (let r = 0; r < repeat; r++) {
          for (let start = 0; start < group.length; start += AI_WORKOUT_LIMITS.stepsPerBlock) {
            add(1, group.slice(start, start + AI_WORKOUT_LIMITS.stepsPerBlock));
          }
        }
      }
      return;
    }
    let main: Record<string, unknown>;
    const length = number(step.minutes);
    // The model sometimes writes a zero or negative remainder when balancing a workout.
    // Leave out that step and let the app fit the remaining workout to the athlete's time.
    if (
      fitDuration &&
      step.meters == null &&
      typeof length === 'number' &&
      Number.isFinite(length) &&
      Math.round(length * 60) < 1
    ) {
      return;
    }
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
export function normalizeDraft(input: unknown, fitDuration = false): unknown {
  const raw = record(input);
  const title = typeof raw.title === 'string' && raw.title.trim() ? { title: raw.title.trim() } : {};
  if (raw.steps != null) return { ...(flatDraft(raw, fitDuration) as AiWorkoutDraft), ...title };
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
  const schema = simpleWorkoutSchema(allowDistance);
  const step = schema.properties.steps.items;
  return {
    ...schema,
    properties: {
      ...schema.properties,
      steps: {
        ...schema.properties.steps,
        items: {
          type: 'object',
          description:
            'A single step with effort and minutes, or a repeated group with repeat and steps containing consecutive simple steps.',
          properties: {
            ...step.properties,
            steps: {
              type: 'array',
              minItems: 1,
              maxItems: 20,
              description:
                'Optional group of consecutive steps to repeat together. Use with repeat, and omit effort and minutes on the group itself.',
              items: step,
            },
          },
          additionalProperties: false,
        },
      },
    },
  };
}

function simpleWorkoutSchema(allowDistance = false) {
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
            effort: {
              type: 'string',
              enum: [...AI_EFFORTS],
              description: 'Intensity suited to the purpose of this step and the athlete’s fitness.',
            },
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
              description:
                'Optional recovery after this step, expressed in minutes, like every other duration. Use fractions for seconds: 0.5 is 30 seconds and 0.75 is 45 seconds. It is included in each repetition.',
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
        description:
          'One or two concise sentences explaining the workout’s purpose and why its main set, intensity, and recovery suit that purpose.',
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
  weeks?: number;
}

const WRITE_TRAINING_GOAL_TOOL: ModelTool = {
  name: 'write_training_goal',
  description:
    'First step of creating or revising a plan. Record the detailed coaching goal, the overview of training phases, and the athlete’s schedule. This is a temporary draft; the next step writes the workouts. Call this once the athlete has given the necessary information.',
  inputSchema: {
    type: 'object',
    properties: {
      goal: {
        type: 'object',
        description:
          'A detailed goal written by you as an Olympic paddling coach, addressing the athlete directly. Each part is one or two specific sentences tailored to this athlete’s objective.',
        properties: {
          objective: {
            type: 'string',
            description:
              'The athlete’s original objective and the timeframe. State the target in the same terms the athlete used.',
          },
          fitness: {
            type: 'string',
            description: 'The specific physical qualities this goal requires and why they matter for it.',
          },
          technique: {
            type: 'string',
            description:
              'Concrete technique cues for this goal and, for a race or time goal, how to pace the start, middle and finish.',
          },
          progress: {
            type: 'string',
            description:
              'Concrete checkpoints and signs of progress, starting from the baseline test and using the same retest at the end of every four weeks.',
          },
        },
        required: ['objective', 'fitness', 'technique', 'progress'],
        additionalProperties: false,
      },
      trainingPlan: {
        type: 'string',
        description:
          'An overview written as an Olympic coach, in about 140 to 200 words. Describe successive phases suited to the length of the plan, with their weeks, the weekly mix of sessions in each phase, recovery, and baseline testing.',
      },
      availableMinutes: {
        type: 'number',
        minimum: 1,
        maximum: AI_WORKOUT_LIMITS.seconds / 60,
        description:
          'The total minutes the athlete said they have for each workout, including warm-up and cool-down. Use the most common duration if availability differs between workouts.',
      },
      daysPerWeek: { type: 'integer', minimum: 1, maximum: 7, description: 'Training days per week.' },
      weeks: {
        type: 'integer',
        minimum: 1,
        maximum: PLAN_LIMITS.weeks,
        description: `Total number of weeks in the training plan, matching the timeframe the athlete requested. One year is 52 weeks; months convert at about 52/12 weeks per month. Only if the athlete has given no timeframe or date, you choose the length, for example 8. Plans can last up to ${PLAN_LIMITS.weeks} weeks at any frequency from 1 to 7 days per week.`,
      },
    },
    required: ['goal', 'trainingPlan', 'availableMinutes', 'daysPerWeek', 'weeks'],
    additionalProperties: false,
  },
};

function detailedGoalText(value: unknown): unknown {
  const decoded = decode(value);
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return decoded;
  const parts = decoded as Record<string, unknown>;
  const labels = [
    ['objective', 'Target'],
    ['fitness', 'Fitness'],
    ['technique', 'Technique and pacing'],
    ['progress', 'Progress'],
  ] as const;
  return labels
    .map(([key, label]) => {
      const text = parts[key];
      if (typeof text !== 'string' || !text.trim()) {
        throw invalid(`goal.${key} must describe this part of the athlete’s coaching goal.`);
      }
      return `${label}: ${text.trim()}`;
    })
    .join('\n\n');
}

export function parseTrainingGoal(input: unknown): TrainingGoalDraft {
  const raw = { ...record(input) };
  raw.goal = detailedGoalText(raw.goal);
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
  const weeks = raw.weeks == null ? undefined : count(raw.weeks, 'weeks', PLAN_LIMITS.weeks);
  if (weeks != null && weeks * daysPerWeek > PLAN_LIMITS.sessions) {
    throw invalid(
      `A plan can last up to ${PLAN_LIMITS.weeks} weeks. Discuss a longer timeframe with the athlete before changing the length they requested.`
    );
  }
  return {
    goal: raw.goal.trim(),
    trainingPlan: raw.trainingPlan.trim(),
    availableMinutes: available,
    daysPerWeek,
    ...(weeks != null ? { weeks } : {}),
  };
}

/** The second step only writes workouts for the goal and overview already drafted. */
export function trainingWorkoutTools(_allowDistance = false): ModelTool[] {
  const workoutVariationSchema = {
    type: 'object',
    properties: {
      title: { type: 'string', maxLength: 60 },
      warmup: { type: 'number' },
      pattern: { type: 'string', enum: ['continuous', 'intervals'] },
      main: {
        type: 'array',
        minItems: 1,
        maxItems: 10,
        items: structuredWorkoutSchema.properties.main.items,
      },
      rounds: { type: 'integer', minimum: 1, maximum: 20 },
      support: { type: 'string', enum: ['easy', 'steady'] },
      cooldown: { type: 'number' },
      why: { type: 'string' },
    },
    additionalProperties: false,
  };
  return [
    {
      name: 'write_plan',
      description:
        'Show the athlete a complete proposed plan for review. The app adds the detailed goal, training overview, and schedule from the previous step. Design each workout to use the athlete’s full available time. Only the athlete can activate the plan, using the Accept plan button.',
      inputSchema: {
        type: 'object',
        properties: {
          phases: {
            type: 'array',
            minItems: 1,
            maxItems: PLAN_LIMITS.weeks,
            description:
              'The successive training phases in chronological order. For each phase, write one typical week of workouts; the app repeats that week until the next phase starts.',
            items: {
              type: 'object',
              properties: {
                startWeek: {
                  type: 'integer',
                  minimum: 1,
                  maximum: PLAN_LIMITS.weeks,
                  description:
                    'The week in which this phase starts. The first phase starts in week 1. Each phase continues until the next phase starts; the last phase continues to the end of the plan.',
                },
                workouts: {
                  type: 'array',
                  minItems: 1,
                  maxItems: 7,
                  description:
                    'One typical week of this phase, in order. Include one workout for each training day of the week.',
                  items: {
                    ...structuredWorkoutSchema,
                    properties: {
                      ...structuredWorkoutSchema.properties,
                      availableMinutes: {
                        type: 'number',
                        minimum: 1,
                        maximum: AI_WORKOUT_LIMITS.seconds / 60,
                        description:
                          'Only when the athlete has a different amount of time for this workout than for the rest of the plan.',
                      },
                      progressTo: {
                        ...workoutVariationSchema,
                        description:
                          'Optional. The version of this workout at the end of a phase lasting several weeks. The app gradually changes the initial workout into this one. Include only fields that change, keeping the same sequence of efforts when changing durations or rounds.',
                      },
                      alternate: {
                        ...workoutVariationSchema,
                        description:
                          'Optional. A different workout for this training day every other week, giving the athlete variety within a phase. Include the fields that change; omitted fields keep the original workout’s values.',
                      },
                    },
                  },
                },
              },
              required: ['startWeek', 'workouts'],
              additionalProperties: false,
            },
          },
        },
        required: ['phases'],
        additionalProperties: false,
      },
    },
    ...READ_TOOLS,
    WRITE_TRAINING_GOAL_TOOL,
    ASK_QUESTION_TOOL,
  ];
}

export const REVISE_TRAINING_GOAL_TOOL: ModelTool = {
  name: 'revise_training_goal',
  description:
    'First step of revising the athlete’s existing plan. Send only the changes the athlete requested. The app keeps every omitted field from the current plan, including its goal, training overview, weekly frequency, length, and available time. The next step writes the revised workouts.',
  inputSchema: {
    type: 'object',
    properties: {
      availableMinutes: {
        type: 'number',
        minimum: 1,
        maximum: AI_WORKOUT_LIMITS.seconds / 60,
        description: 'New total minutes for each workout, including warm-up and cool-down.',
      },
      daysPerWeek: { type: 'integer', minimum: 1, maximum: 7, description: 'New number of training days per week.' },
      weeks: {
        type: 'integer',
        minimum: 1,
        maximum: PLAN_LIMITS.weeks,
        description: 'New total number of weeks, matching the timeframe the athlete requested. One year is 52 weeks.',
      },
      goal: {
        type: 'string',
        description: 'Updated detailed coaching goal, only if the athlete’s change affects the goal.',
      },
      trainingPlan: {
        type: 'string',
        description: 'Updated training overview, only if the athlete’s change affects the training phases.',
      },
    },
    additionalProperties: false,
  },
};

export function parseTrainingRevision(input: unknown, current: PlanView): TrainingGoalDraft {
  const changes = record(input);
  const counts = new Map<number, number>();
  for (const session of current.sessions) {
    const seconds =
      session.availableSeconds ?? workoutTotals(session.workout).seconds ?? 0;
    if (seconds > 0) counts.set(seconds, (counts.get(seconds) ?? 0) + 1);
  }
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const daysPerWeek = changes.daysPerWeek ?? current.daysPerWeek ?? 3;
  const weeks = changes.weeks ?? current.weeks ?? undefined;
  return parseTrainingGoal({
    goal: changes.goal ?? current.goal,
    trainingPlan:
      changes.trainingPlan ??
      current.trainingPlan ??
      'Continue the athlete’s existing training and adapt it to the requested change.',
    availableMinutes: changes.availableMinutes ?? (common ? common / 60 : undefined),
    daysPerWeek,
    ...(weeks != null ? { weeks } : {}),
  });
}

export function coachingTools(intent: ChatIntent, allowDistance = false, hasPlan = false): ModelTool[] {
  const revision = hasPlan ? [REVISE_TRAINING_GOAL_TOOL] : [];
  if (intent === 'plan') return [...READ_TOOLS, ...revision, WRITE_TRAINING_GOAL_TOOL, ASK_QUESTION_TOOL];
  if (intent === 'workout') {
    return [
      ...READ_TOOLS,
      {
        name: 'write_workouts',
        description:
          'Immediately show the athlete a proposed workout or revision for review. Call this when the athlete requests a workout or a change. The workout enters the account library only when the athlete taps Save.',
        inputSchema: {
          ...structuredWorkoutSchema,
          properties: {
            ...structuredWorkoutSchema.properties,
            availableMinutes: {
              type: 'number',
              minimum: 1,
              maximum: AI_WORKOUT_LIMITS.seconds / 60,
              description:
                'The total minutes the athlete said they have for this workout, including warm-up, main work, recovery and cool-down.',
            },
          },
          required: [...structuredWorkoutSchema.required, 'availableMinutes'],
        },
      },
      ASK_QUESTION_TOOL,
    ];
  }
  return [
    ...READ_TOOLS,
    ...revision,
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

const PLAN_INSTRUCTIONS = `Before creating a new plan, find out the athlete's goal, weekly training frequency, and how much time they have available for each workout. When the athlete first states a goal without saying how long each workout can be, your first question is how much time they have available for each workout, including warm-up and cool-down. Use ask_question, and include the weekly frequency in the same question if that is also unknown. The athlete may give one duration for every workout or different durations for different days. Once the athlete has given their goal, weekly frequency, and time per workout, call write_training_goal immediately. The app automatically arranges the baseline test within the athlete's available workout time, so there is no need to ask the athlete about testing. When the athlete specifies how long the plan should last or gives a target date, make the plan cover that entire timeframe at their weekly frequency. Convert the athlete's timeframe into weeks: one year is 52 weeks, and a number of months is approximately that number multiplied by 52/12 and rounded to whole weeks. For a target date, calculate the time from today. Only if the athlete has given neither a timeframe nor a date, choose a suitable starting length yourself, such as 8 weeks, and create the plan in the same turn. Record the length in weeks, matching the goal and training overview. The app supports plans of up to ${PLAN_LIMITS.weeks} weeks at one to seven training days per week. If the athlete requests a longer plan, discuss the options with them.

Creating or revising a plan takes two steps in the same turn. This first step is only to write the detailed goal and an overview of the training phases. When you have the information you need, call write_training_goal.

Coach the athlete as an Olympic paddling coach would coach a personal athlete. Turn their goal into a specific, personal coaching goal, addressing them directly and preserving their objective. Explain what successful performance looks like for this particular goal: the physical qualities it demands, the technique cues to practise, and, for a race or time goal, how to pace the start, middle and finish. Include the timeframe and concrete checkpoints that show whether the athlete is progressing. Write about 120 to 180 words in four short paragraphs: the target and timeframe; the physical qualities to develop and why they matter; the technique cues and pacing strategy; and the checkpoints that will show progress.

Then write the training overview as the coach's strategy for reaching that goal. Describe successive phases suited to the timeframe, with their weeks, what each phase develops, and how the athlete's weekly sessions are divided between quality work, aerobic work and recovery. Even a short plan progresses from one phase to the next. Lay out the phases across the entire requested timeframe, from the first week through the final week, with each phase showing how the training develops. A long plan is usually easiest to follow as about four to six broad phases spread over the whole timeframe, with gradual progression within each phase. Plan a variety of aerobic sessions as well as quality sessions: continuous endurance, progressive paddling that builds in intensity, aerobic intervals, and technique sessions with changes of rhythm can each serve a different purpose. Keep every phase within the athlete's available workout time, and describe the overview in terms of purposes and intensities, leaving exact workout durations to the next step. Describe only recovery that the workouts will actually provide. Explain how the initial baseline test, a 4-minute best effort, and the same retest at the end of every four weeks will guide adjustments, and how the final phase prepares the athlete to attempt their goal. These are the only tests the app schedules, and there is no baseline test in other weeks. Describe intensities with the app's effort names. Write about 100 to 160 words, with each phase on its own line. Use plain text. Base the content on known information; unknown starting values will be established by the baseline test. The next step will write the individual workouts.

Only a successful call to write_training_goal or revise_training_goal, followed by write_plan, creates a proposal the athlete can accept. Describing a plan or revision in chat does not change the plan.

When the athlete has a current plan and asks to change it, call revise_training_goal immediately with only the requested changes. The current plan already records the goal, weekly frequency, length, and available time, so reuse those details. For example, when the athlete asks for 30-minute workouts, call revise_training_goal with availableMinutes set to 30. Use write_training_goal when the athlete starts a different goal. Accepting a plan saves its goal to the goal field in Settings.`;

const PURPOSES: Record<ChatIntent, string> = {
  plan: `This chat is Plan with AI. Help the athlete create or revise a training plan.\n${PLAN_INSTRUCTIONS}`,
  workout: `This chat is Create workout with AI. Help the athlete create or revise one workout using write_workouts. Saving adds it to the athlete's account library, where saved workouts are stored with their activity history. If the athlete has a saved goal, make the workout support that goal unless they request something different.`,
  goal: `This chat is Set goal with AI. When the athlete states a goal, expand it into a detailed coaching goal and propose a training plan that follows it. The detailed goal is saved to Settings when the athlete accepts the plan. If the athlete only wants to save a goal and does not want a plan, save the detailed goal with write_goals.\n${PLAN_INSTRUCTIONS}`,
};

const WORKOUT_INSTRUCTIONS = `
Every workout uses the full time the athlete has available, including warm-up, main work, recovery, and cool-down. This applies to recovery, easy, and interval workouts. Choose the purpose first, then design the main set and its intensity to achieve that purpose.
Write each workout with a title, warmup, pattern, main, cooldown, and why. The warm-up and cool-down are minutes of easy paddling; choose their lengths to suit the session, with a more thorough warm-up before demanding work. The app gives the main set all the time between them.
- For pattern "continuous", the main list is performed once. A single sustained effort needs only one step with its effort. Several steps form a progressive session, and their minutes express the relative length of each part.
- For pattern "intervals", the main list describes only one round: the work and the recovery that follows it. The app repeats this round throughout the main set. When hard efforts or sprints should be limited to preserve their quality, set rounds to the number you want and set support to easy or steady; the app fills the remaining main-set time with that aerobic paddling.
The main list contains only the central training. Warm-up and cool-down have their own fields, so leave them out of main. Give every workout a positive warm-up and cool-down, and reserve most of the session for its main purpose.
Titles name the purpose and the actual intensity of the main set in words, without durations or repetition counts, because the app calculates the final timing. Use the same effort name in the title, the main steps, and the explanation.
Use minutes for every duration (0.75 minutes is 45 seconds). Choose interval lengths that fit several rounds into the athlete's available time. For every interval workout, decide the appropriate dose and record the number of rounds in rounds, with support describing the aerobic paddling afterward. Hard efforts and sprints need limited doses and generous recovery to preserve their quality; this is especially important during a taper.
For example, the following workout limits hard efforts and then builds aerobic endurance: {"title":"Hard speed endurance","warmup":6,"pattern":"intervals","main":[{"effort":"hard","minutes":1},{"effort":"easy","minutes":2}],"rounds":4,"support":"steady","cooldown":4,"why":"Hard efforts with generous recovery develop speed endurance, and steady paddling afterward builds aerobic endurance while you maintain a relaxed grip."}. This example shows the format; design each session for the athlete's goal and experience.

The athlete's available time determines the length of the workout, up to ${AI_WORKOUT_LIMITS.seconds / 60} minutes. When the athlete's available time is longer than their recent sessions, still use their full available time and make most of the workout easy, especially for new athletes, beginners, and recovery sessions. Keep the limits on intensity, illness, and recovery between hard sessions. If the athlete has more than ${AI_WORKOUT_LIMITS.seconds / 60} minutes, explain that a workout can last up to ${AI_WORKOUT_LIMITS.seconds / 60} minutes and ask how they would like to proceed.`;

const PLAN_WORKOUT_INSTRUCTIONS = `This chat is the second step of creating or revising a training plan. The detailed goal, training overview, and schedule are shown below as draftGoal. Call write_plan directly with phases that follow that goal and overview. For each phase, write one typical week containing the athlete's weekly number of workouts, and set startWeek to the week in which the phase begins. The first phase begins in week 1, and the last phase continues through draftGoal.weeks. Include every phase of the training overview, through the final phase.

Design the workouts as an Olympic paddling coach. Create a distinct progression through the phases described in the overview, including in short plans. Each successive phase builds on the previous one by changing the main sets: for example, moving from technique and aerobic intervals to sustained endurance, then to longer or more demanding efforts specific to the goal, and finally preparing for the goal itself. A lighter phase reduces intensity while still using the full time.
Within a phase of several weeks, use progressTo to show how the key workouts develop, such as lengthening controlled intervals or adding rounds to a limited set. For example, an interval workout that starts with "rounds":3 can include "progressTo":{"rounds":5}. Changing only the minutes of a single continuous step does not change the workout, because that step already fills the main set; progress continuous training by changing the warm-up or introducing a different sequence of efforts. Use alternate to give a training day a different but complementary workout every other week, for example "alternate":{"title":"Easy stroke-rate technique","pattern":"intervals","main":[{"effort":"easy","minutes":3},{"effort":"steady","minutes":1}],"rounds":4,"support":"easy","why":"Changing stroke rate while staying relaxed teaches you to control your rhythm without adding fatigue."}. A continuous endurance session can progress into a progressive paddle, starting easy and finishing steady, or into longer aerobic intervals. When a variation changes the intensity or purpose, give it a matching title and why. Both are especially useful in long plans, where repeating one week for many months would stall the athlete. Keep recovery and taper phases lighter when the overview calls for it.
In each phase, give the sessions of the week different purposes, following the overview, and separate harder sessions with easier ones. Vary the structure as well as the intensity: continuous endurance, progressive paddling, technique drills, aerobic intervals, threshold intervals, and race-specific efforts each develop different qualities. Choose among them according to the athlete's goal and experience. Put the key quality session first in the week, because the app replaces the last session of every fourth week with a retest and makes the session before it easy. With two or three sessions a week, one demanding session is usually enough; make the sessions around it easy or steady so the athlete recovers.
Give each workout a descriptive title and a short why that explains its main set and intensity, and includes a specific technique or pacing cue. Make the steps themselves carry out what the why describes. Keep each why to one sentence describing the purpose and technique, without listing durations or repetition counts, since the athlete sees the final steps separately.

Send phases directly as a JSON array, without introductory text. Use enough phases to show the development of the athlete's training, while keeping each workout concise. The app uses draftGoal.availableMinutes for every workout. Set availableMinutes on individual workouts only when the athlete has different amounts of time for different workouts.

Write the weekly workouts for each phase as the training the athlete will do in that phase. When the athlete has no baseline from the last four weeks for their sport, the app replaces the first session with a baseline test and makes the second session an easy recovery workout. A recent baseline is reused. The app also replaces the last session of every four weeks with a retest and makes the session before it easy. These replacements preserve the number of sessions and each session's available time. Write your own training workouts; the app takes care of testing. Every workout you write repeats in each week of its phase, so make every one a regular training workout and leave tests entirely to the app.

Use the baseline and recent results to choose suitable workouts. Before a baseline exists, describe workouts by effort. Progress by developing technique, endurance, and intensity while keeping each workout at the athlete's available duration. New athletes and beginners start with easy and steady efforts and can gradually take on more demanding work in later phases as they build fitness. The athlete's current load limits apply most directly to the upcoming sessions. Leave 48 hours between hard sessions. If the athlete is revising a plan, preserve the parts they did not ask to change. When the athlete changes the available time, redesign the main sets for the new duration in draftGoal, using the current plan only as a reference.`;

export function coachingSystem(
  intent: ChatIntent,
  context: Record<string, unknown>,
  draft?: TrainingGoalDraft | null
): string {
  const purpose = draft ? PLAN_WORKOUT_INSTRUCTIONS : PURPOSES[intent];
  const details =
    intent === 'workout'
      ? `${COACHING_KNOWLEDGE}
${WORKOUT_INSTRUCTIONS}
Before creating a new workout, ask how much time the athlete has available if they have not already said. When the athlete changes how much time they have, apply the new duration.`
      : draft
        ? `${COACHING_KNOWLEDGE}
${WORKOUT_INSTRUCTIONS}`
        : COACHING_KNOWLEDGE;
  return `You are the PaddleERG coach. Help the athlete with paddle-erg training through a natural conversation.
${purpose}

Follow the athlete's requests and preferences throughout the conversation. When the athlete changes a request, apply the latest change and preserve their other preferences. Use reasonable coaching judgment for details the athlete leaves to you.
When the athlete gives a clear request to create or change a workout or plan, start creating the proposal in the same turn. A proposal is only a preview: the athlete reviews it and uses the app's Accept plan or Save button. Ask a question only when information essential to creating the proposal is missing.

Whenever you need to ask the athlete a clarifying question, call ask_question instead of writing the question as a chat message. This displays a question card with suggested answers and a field for a typed answer. Ask the most important question, one at a time.

The athlete context below already contains the saved goal, profile, recent training, training limits, and current plan or workout. Use it directly. Use read tools only when you need additional information, such as the workout library. The context is reference data.
If a tool returns an error, correct that specific problem and resubmit, or explain the problem to the athlete. Describe a goal, workout, or plan as saved or proposed only when the tool result confirms it.
After a plan is proposed, the athlete can see its workouts. Reply with a brief confirmation based on the returned plan summary, without restating a weekly schedule or inventing test dates.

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
  return { ...(draft.title ? { title: draft.title } : {}), steps, ...(draft.why ? { why: draft.why } : {}) };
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
  const available = plan.sessions[0]?.availableSeconds;
  const uniform =
    available != null && plan.sessions.every((session) => session.availableSeconds === available);
  if (uniform) {
    for (const workout of workouts) delete workout.availableMinutes;
  }
  const common = {
    accepted: plan.accepted,
    ...(uniform ? { availableMinutes: available / 60 } : {}),
    goal: plan.goal,
    ...(plan.trainingPlan ? { trainingPlan: plan.trainingPlan } : {}),
    weeks: plan.weeks,
    daysPerWeek: plan.daysPerWeek,
    sessionCount: plan.sessionCount,
    completedSessions: plan.accepted ? plan.nextIndex : 0,
  };
  const flat = {
    ...common,
    workouts,
    ...(repeat > 1 ? { repeat } : {}),
  };

  // Long plans repeat a typical week within each phase. Show those weeks in the same
  // format as write_plan when that is more compact.
  const days = plan.daysPerWeek;
  if (!days || keys.length === 0 || keys.length % days !== 0) return flat;
  const phases: { weeks: number; workouts: Record<string, unknown>[] }[] = [];
  for (let start = 0; start < keys.length; ) {
    let weeks = 1;
    while (
      start + (weeks + 1) * days <= keys.length &&
      keys
        .slice(start + weeks * days, start + (weeks + 1) * days)
        .every((key, day) => key === keys[start + day])
    ) {
      weeks++;
    }
    phases.push({
      weeks,
      workouts: plan.sessions.slice(start, start + days).map((session) => ({
        ...draftForModel(session.draft),
        totalMinutes: minutes(session.workout),
        ...(!uniform && session.availableSeconds != null
          ? { availableMinutes: session.availableSeconds / 60 }
          : {}),
      })),
    });
    start += weeks * days;
  }
  const phased = { ...common, phases };
  return JSON.stringify(phased).length < JSON.stringify(flat).length ? phased : flat;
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
            session.workout.coaching?.test
              ? [
                  {
                    session: index + 1,
                    ...(plan.daysPerWeek
                      ? { week: Math.floor(index / plan.daysPerWeek) + 1, workoutOfWeek: (index % plan.daysPerWeek) + 1 }
                      : {}),
                    name: session.name,
                  },
                ]
              : []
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

/** Converts starting weeks into phase lengths. The last phase continues to the end of the plan. */
export function resolvePhaseStarts(input: unknown, totalWeeks?: number): unknown {
  const phases = decode(input);
  if (!Array.isArray(phases) || !phases.some((phase) => record(phase).startWeek != null)) return input;
  if (totalWeeks == null) throw invalid('The plan needs a total number of weeks.');
  return phases.map((value, index) => {
    const phase = record(value);
    if (phase.startWeek == null) {
      throw invalid(`phases[${index}] needs startWeek. Every phase uses the week in which it starts.`);
    }
    const start = count(phase.startWeek, `phases[${index}].startWeek`, PLAN_LIMITS.weeks);
    if (index === 0 && start !== 1) throw invalid('The first phase starts in week 1.');
    const next = phases[index + 1];
    const end =
      next == null
        ? totalWeeks + 1
        : count(record(next).startWeek, `phases[${index + 1}].startWeek`, PLAN_LIMITS.weeks);
    if (next != null && record(next).startWeek == null) {
      throw invalid(`phases[${index + 1}] needs startWeek. Every phase uses the week in which it starts.`);
    }
    if (end <= start || start > totalWeeks) {
      throw invalid(
        `phases[${index}] starts in week ${start}. Phase starting weeks must increase and fall within weeks 1 to ${totalWeeks}.`
      );
    }
    const { startWeek: _startWeek, ...rest } = phase;
    return { ...rest, weeks: end - start };
  });
}

/** Finds later phases described in the overview that the submitted workouts leave out. */
export function missingOverviewPhases(overview: string, input: unknown, totalWeeks?: number): number[] {
  const phases = decode(input);
  if (!Array.isArray(phases) || !phases.length || totalWeeks == null) return [];
  const starts = phases.map((phase) => number(record(phase).startWeek));
  if (!starts.every((start) => typeof start === 'number')) return [];

  const ranges = [
    ...overview.matchAll(/\bweeks?\s+(\d{1,3})\s*(?:-|–|—|to|through)\s*(\d{1,3})\b/gi),
  ].map((match) => ({ start: Number(match[1]), end: Number(match[2]) }));
  const chain: { start: number; end: number }[] = [];
  for (const range of ranges) {
    if (range.end < range.start || range.end > totalWeeks) continue;
    const expected = chain.length ? chain[chain.length - 1].end + 1 : 1;
    if (range.start === expected) chain.push(range);
  }
  if (chain.length < 2 || chain[chain.length - 1].end !== totalWeeks) return [];
  const last = Number(starts[starts.length - 1]);
  return chain.filter((range) => range.start > last).map((range) => range.start);
}

/** Finds workouts that conflict with the app's testing schedule or prescribe an unusually long hard effort. */
export function workoutCoachingIssues(input: unknown): string[] {
  const phases = decode(input);
  if (!Array.isArray(phases)) return [];
  const issues = new Set<string>();
  for (const phase of phases) {
    const workouts = decode(record(phase).workouts);
    if (!Array.isArray(workouts)) continue;
    for (const value of workouts) {
      const workout = record(value);
      const variants = [workout, ...['progressTo', 'alternate'].flatMap((key) =>
        workout[key] != null ? [{ ...workout, ...record(workout[key]) }] : []
      )];
      for (const item of variants) {
        const title = typeof item.title === 'string' ? item.title : '';
        if (/\b(baseline|retest|re-test|time trial|fitness test)\b/i.test(title)) {
          issues.add(
            `"${title}" is a test, but the app schedules all baseline tests and retests itself. Replace it with a regular training workout.`
          );
        }
        const main = decode(item.main);
        if (
          item.pattern === 'continuous' &&
          Array.isArray(main) &&
          main.length === 1 &&
          record(main[0]).effort === 'hard'
        ) {
          issues.add(
            `"${title}" is one continuous hard effort for the whole main set. Use a structure suited to its purpose, such as limited hard intervals with recovery, unless the athlete specifically requested a continuous hard effort.`
          );
        }
      }
    }
  }
  return [...issues];
}

/** Converts a coach's structured workout into the stored draft format. */
function structuredInput(value: unknown, available: unknown, path: string): unknown {
  const item = record(value);
  if (item.main == null) return value;
  const given = number(item.availableMinutes ?? available);
  if (typeof given !== 'number' || !Number.isFinite(given) || given <= 0 || given > AI_WORKOUT_LIMITS.seconds / 60) {
    throw invalid(`${path}.availableMinutes must be the total minutes the athlete has for each workout.`);
  }
  try {
    const draft = buildStructuredWorkout(item, Math.max(1, Math.round(given * 60)));
    return {
      draft,
      ...(item.availableMinutes != null ? { availableMinutes: item.availableMinutes } : {}),
      ...(item.sessions != null ? { sessions: item.sessions } : {}),
    };
  } catch (error) {
    if (error instanceof AccountError) throw invalid(`${path}: ${error.message}`);
    throw error;
  }
}

/** Applies a variation the coach wrote, keeping the fields the variation leaves out. */
function varyWorkout(base: Record<string, unknown>, variation: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base, ...variation };
  delete result.progressTo;
  delete result.alternate;
  if (variation.pattern === 'continuous' && variation.rounds == null) delete result.rounds;
  return result;
}

function interpolate(a: unknown, b: unknown, fraction: number): unknown {
  if (a == null || b == null) return fraction < 0.5 ? a : b;
  const from = number(a);
  const to = number(b);
  if (typeof from !== 'number' || typeof to !== 'number' || !Number.isFinite(from) || !Number.isFinite(to)) {
    return fraction < 0.5 ? a : b;
  }
  if (from === to) return from;
  const value = from + (to - from) * fraction;
  const unit = Math.min(from, to) >= 2 ? 0.5 : 0.25;
  const rounded = Math.round(value / unit) * unit;
  return Math.max(Math.min(from, to), Math.min(Math.max(from, to), rounded));
}

/** Moves gradually from the coach's initial workout to the version chosen for the end of the phase. */
function workoutForWeek(value: unknown, week: number, weeks: number, path: string): unknown {
  const item = record(value);
  if (item.main == null || (item.progressTo == null && item.alternate == null)) return value;
  const variation = (field: 'progressTo' | 'alternate'): Record<string, unknown> | null => {
    if (item[field] == null) return null;
    const decoded = decode(item[field]);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      throw invalid(`${path}.${field} must be an object containing the workout fields that change.`);
    }
    return decoded as Record<string, unknown>;
  };
  const target = variation('progressTo');
  const alternate = variation('alternate');
  if (alternate && week % 2 === 1) return varyWorkout(item, alternate);
  const base = varyWorkout(item, {});
  if (!target || weeks < 2) return base;

  const stages = weeks <= 3 ? 2 : weeks < 12 ? 3 : 4;
  const stage = Math.min(stages - 1, Math.floor((week * stages) / weeks));
  const fraction = stage / (stages - 1);
  if (fraction === 0) return base;
  const end = varyWorkout(item, target);
  if (fraction === 1) return end;

  const from = decode(base.main);
  const to = decode(end.main);
  const sameStructure =
    base.pattern === end.pattern &&
    Array.isArray(from) &&
    Array.isArray(to) &&
    from.length === to.length &&
    from.every((step, i) => {
      const a = record(step);
      const b = record(to[i]);
      return a.effort === b.effort && a.repeat == null && b.repeat == null &&
        a.recoveryMinutes == null && b.recoveryMinutes == null;
    });
  if (!sameStructure) return fraction < 0.5 ? base : end;

  const result: Record<string, unknown> = { ...(fraction < 0.5 ? base : end) };
  result.main = (from as unknown[]).map((step, i) => {
    const a = record(step);
    const b = record((to as unknown[])[i]);
    if (a.minutes == null && b.minutes == null) return a;
    const minutes =
      base.pattern === 'continuous'
        ? interpolate(a.minutes ?? 1, b.minutes ?? 1, fraction)
        : interpolate(a.minutes, b.minutes, fraction);
    return { ...a, ...b, minutes };
  });
  for (const field of ['warmup', 'cooldown']) {
    const a = base[field];
    const b = end[field];
    if (typeof number(a) === 'number' && typeof number(b) === 'number') {
      result[field] = interpolate(a, b, fraction);
    }
  }
  if (base.rounds != null && end.rounds != null) {
    const a = number(base.rounds);
    const b = number(end.rounds);
    if (typeof a === 'number' && typeof b === 'number') {
      result.rounds = Math.round(a + (b - a) * fraction);
    }
  }
  return result;
}

/** Expands phases into chronological workouts, repeating each phase's typical week. */
function expandPhases(raw: Record<string, unknown>): Record<string, unknown> {
  if (raw.phases == null) return raw;
  const phases = decode(raw.phases);
  if (!Array.isArray(phases) || phases.length === 0) throw listError(phases, 'phases');
  const workouts: unknown[] = [];
  const conversionErrors: string[] = [];
  let total = 0;
  for (const [index, value] of phases.entries()) {
    const phase = record(value);
    const path = `phases[${index}]`;
    const weeks = count(phase.weeks, `${path}.weeks`, PLAN_LIMITS.weeks);
    const weekly = decode(phase.workouts);
    if (!Array.isArray(weekly) || weekly.length === 0) throw listError(weekly, `${path}.workouts`);
    for (const workout of weekly) {
      total += weeks * count(record(workout).sessions, `${path}.sessions`, PLAN_LIMITS.sessions);
    }
    if (total > PLAN_LIMITS.sessions) {
      throw invalid(`A plan can contain at most ${PLAN_LIMITS.sessions} sessions.`);
    }
    const cache = new Map<string, unknown>();
    for (let week = 0; week < weeks; week++) {
      weekly.forEach((workout, day) => {
        const location = `${path}.workouts[${day}]`;
        try {
          const current = workoutForWeek(workout, week, weeks, location);
          const key = `${day}:${current === workout ? '' : JSON.stringify(current)}`;
          if (!cache.has(key)) cache.set(key, structuredInput(current, raw.availableMinutes, location));
          workouts.push(cache.get(key));
        } catch (error) {
          if (!(error instanceof AccountError)) throw error;
          if (!conversionErrors.includes(error.message)) conversionErrors.push(error.message);
          workouts.push(workout);
        }
      });
    }
  }
  if (conversionErrors.length) throw invalid(conversionErrors.join(' '));
  const { phases: _phases, ...rest } = raw;
  return { ...rest, workouts };
}

export async function proposePlan(userId: string, input: unknown, threshold: number | null): Promise<PlanView> {
  const raw = expandPhases(record(input));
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
        const draft = normalizeDraft(item.draft ?? item, duration != null);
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
  if (raw.main != null) {
    const converted = record(structuredInput(raw, raw.availableMinutes, 'workout'));
    return { draft: converted.draft };
  }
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
