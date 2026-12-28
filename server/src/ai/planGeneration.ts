import {
  checkLoadLimits,
  convertAiDraft,
  parseAiDraft,
  workoutTotals,
  type AiDraftStep,
  type AiEffort,
  type AiWorkoutDraft,
} from '@paddleerg/shared';
import { AccountError } from '../account/errors';
import { answeredPlanQuestion, hasPlanFrequency, hasPlanTimeframe, type ChatLine } from './chatQuestion';
import type { ModelChatMessage, ModelClient, ModelTool } from './model';
import { PLAN_LIMITS, readPlanForCoach, writeProposedPlan, type PlanView } from './plan';
import { containsPrivateData } from './privacy';
import { intensityForDraft, loadWorkoutBuildContext, type WorkoutBuildContext } from './workoutContext';

const NUMBERS: Record<string, number> = {
  once: 1,
  one: 1,
  twice: 2,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};
const NUMBER = `\\d+|${Object.keys(NUMBERS).join('|')}`;
const numberOf = (value: string): number => (/^\d+$/.test(value) ? Number(value) : NUMBERS[value.toLowerCase()] ?? 0);
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export interface PlanRequest {
  goal: string;
  weeks: number | null;
  daysPerWeek: number;
  count: number;
  kind: 'sprint' | 'endurance' | 'habit' | 'general';
  distanceMeters: number | null;
  targetSeconds: number | null;
  changes: string[];
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function list(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function numeric(value: unknown): unknown {
  if (typeof value === 'string' && /^\s*\d+(?:\.\d+)?\s*$/.test(value)) return Number(value);
  return value;
}

function duration(seconds: number): string {
  const whole = Math.max(1, Math.round(seconds));
  if (whole < 60) return `${whole} seconds`;
  if (whole % 60 === 0) return `${whole / 60} minute${whole === 60 ? '' : 's'}`;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function distanceLabel(meters: number): string {
  return meters >= 1000 && meters % 1000 === 0 ? `${meters / 1000} km` : `${meters} m`;
}

export function readPlanRequest(messages: readonly ChatLine[]): PlanRequest {
  const users = messages.map((message, index) => ({ ...message, index })).filter((message) => message.role === 'user');
  const first = users[0];
  const goal = first?.text.trim() || 'Build a steady paddling habit';
  let weeks: number | null = null;
  let daysPerWeek = 3;
  const changes: string[] = [];

  for (const [position, message] of users.entries()) {
    const text = message.text;
    const answered = answeredPlanQuestion(messages, message.index);
    let schedule = false;

    const time = [...text.matchAll(new RegExp(`\\b(${NUMBER})\\s*(weeks?|months?)\\b`, 'gi'))].pop();
    if (time) {
      const value = numberOf(time[1]) * (/month/i.test(time[2]) ? 4 : 1);
      weeks = clamp(value || 1, 1, 52);
      schedule = true;
    } else if (/\bno set date\b|\bno deadline\b/i.test(text)) {
      weeks = null;
      schedule = true;
    } else if (answered === 'time') {
      const bare = text.trim().match(new RegExp(`^(?:about\\s+)?(${NUMBER})$`, 'i'));
      weeks = bare ? clamp(numberOf(bare[1]) || 8, 1, 52) : 8;
      schedule = true;
    }

    const frequency = [
      ...text.matchAll(
        new RegExp(`\\b(${NUMBER})\\s*(?:(?:times|days|sessions|workouts)\\s*)?(?:a|per|each|every|/)\\s*week\\b`, 'gi')
      ),
    ].pop();
    if (frequency) {
      daysPerWeek = clamp(numberOf(frequency[1]) || 1, 1, 7);
      schedule = true;
    } else if (/\bdaily\b|\bevery day\b/i.test(text)) {
      daysPerWeek = 7;
      schedule = true;
    } else if (answered === 'frequency') {
      const bare = text.trim().match(new RegExp(`^(${NUMBER})(?:\\s*(?:days|times|sessions))?\\.?$`, 'i'));
      if (bare) daysPerWeek = clamp(numberOf(bare[1]) || 1, 1, 7);
      schedule = true;
    }

    if (position > 0) {
      const onlySchedule =
        answered != null &&
        (hasPlanTimeframe(text) || hasPlanFrequency(text) || text.trim().split(/\s+/).length <= 3);
      if (!onlySchedule || (schedule && /\bchange\b/i.test(text))) {
        if (!(answered && text.trim().split(/\s+/).length <= 3)) changes.push(text);
      }
    }
  }

  const distance = goal.match(/(\d+(?:[.,]\d+)?)\s*(km|kms|kilometers?|kilometres?|m|meters?|metres?)\b/i);
  let distanceMeters: number | null = null;
  if (distance) {
    const value = Number(distance[1].replace(',', '.'));
    const meters = /^k/i.test(distance[2]) ? value * 1000 : value;
    if (meters > 0 && meters <= 100_000) distanceMeters = Math.round(meters);
  }

  let targetSeconds: number | null = null;
  const clock = goal.match(/\b(\d{1,3}):(\d{2})\b/);
  const spoken = goal.match(
    /\b(?:in|under|within|below|less than)\s+(\d+(?:\.\d+)?)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\b/i
  );
  if (clock) targetSeconds = Number(clock[1]) * 60 + Number(clock[2]);
  else if (spoken) {
    const value = Number(spoken[1]);
    targetSeconds = Math.round(value * (/^h/i.test(spoken[2]) ? 3600 : /^m/i.test(spoken[2]) ? 60 : 1));
  }
  if (targetSeconds != null && targetSeconds <= 0) targetSeconds = null;

  let kind: PlanRequest['kind'] = 'general';
  if (distanceMeters != null) kind = distanceMeters <= 1000 ? 'sprint' : 'endurance';
  else if (/\b(sprint|speed|faster|fast|power|intervals?)\b/i.test(goal)) kind = 'sprint';
  else if (/\b(endurance|long|longer|distance|marathon|coastal)\b/i.test(goal)) kind = 'endurance';
  else if (/\b(habit|consistent|regular|beginner|start paddling)\b/i.test(goal) || hasPlanFrequency(goal)) kind = 'habit';
  else if (targetSeconds != null) kind = targetSeconds <= 300 ? 'sprint' : 'endurance';

  const count = clamp((weeks ?? 8) * daysPerWeek, 1, PLAN_LIMITS.sessions);
  return { goal, weeks, daysPerWeek, count, kind, distanceMeters, targetSeconds, changes };
}

const timeStep = (effort: AiEffort, seconds: number): AiDraftStep => ({
  effort,
  endsBy: 'time',
  amount: Math.max(1, Math.round(seconds)),
});

function draftSeconds(draft: AiWorkoutDraft): number {
  return draft.blocks.reduce(
    (sum, block) => sum + block.repeat * block.steps.reduce((inner, step) => inner + (step.endsBy === 'time' ? step.amount : 0), 0),
    0
  );
}

function scaleDraft(draft: AiWorkoutDraft, factor: number): AiWorkoutDraft {
  return {
    ...draft,
    blocks: draft.blocks.map((block) => ({
      ...block,
      steps: block.steps.map((step) => ({ ...step, amount: Math.max(1, Math.round(step.amount * factor)) })),
    })),
  };
}

function goalSentence(request: PlanRequest): string {
  const goal = request.goal.slice(0, 300);
  return /[.!?]$/.test(goal) ? goal : `${goal}.`;
}

function goalPhrase(request: PlanRequest): string {
  const goal = request.goal.replace(/\s+/g, ' ').slice(0, 180).replace(/[.!?]+$/, '');
  return `“${goal}”`;
}

/** Builds a progressive plan from the athlete's goal and schedule. Time-based steps work without a known pace. */
export function fallbackPlanDrafts(request: PlanRequest, context: WorkoutBuildContext): AiWorkoutDraft[] {
  const changes = request.changes.join('\n').toLowerCase();
  const shorter = /\b(shorter|less time|too long|briefer)\b/.test(changes);
  const longer = /\b(longer|more time|too short)\b/.test(changes);
  const easier = /\b(easier|easy|gentler|less intense|too hard|recover|recovery)\b/.test(changes);
  const harder = /\b(harder|more intense|more challenging|too easy)\b/.test(changes);
  const load = context.model.allowedLoad;
  const goal = goalPhrase(request);
  const target =
    request.targetSeconds != null
      ? request.targetSeconds
      : request.distanceMeters != null
        ? Math.round((request.distanceMeters / 500) * (context.load.thresholdPaceSecondsPer500m ?? 150))
        : 120;
  const distance = request.distanceMeters != null ? distanceLabel(request.distanceMeters) : null;

  const drafts: AiWorkoutDraft[] = [];
  for (let index = 0; index < request.count; index++) {
    const progress = request.count <= 1 ? 0 : index / (request.count - 1);
    const phase = progress < 1 / 3 ? 0 : progress < 2 / 3 ? 1 : 2;
    const day = index % request.daysPerWeek;
    // With one day a week, alternate the goal-specific work and easier base sessions.
    const role =
      request.daysPerWeek === 1
        ? index % 2
        : request.daysPerWeek === 2
          ? day
          : day === 0
            ? 0
            : day % 2 === 1
              ? 1
              : 2;
    const shifted = changes.length && !shorter && !longer && !easier && !harder ? (role + changes.length) % 3 : role;
    let factor = shorter ? 0.7 : longer ? 1.2 : 1;
    const intensity = (effort: AiEffort): AiEffort => {
      if (easier) return effort === 'rest' ? 'rest' : effort === 'easy' ? 'easy' : 'steady';
      if (harder && effort === 'steady' && phase > 0) return 'threshold';
      return effort;
    };

    let draft: AiWorkoutDraft;
    if (request.kind === 'sprint') {
      const piece = clamp(Math.round((target * [0.5, 0.75, 1][phase]) / 5) * 5, 20, 180);
      const repeats = [4, 4, 3][phase];
      const effort: AiEffort = phase === 0 ? 'steady' : phase === 1 ? 'threshold' : 'hard';
      if (shifted === 1) {
        draft = {
          blocks: [
            { repeat: 1, steps: [timeStep('easy', 300)] },
            { repeat: repeats, steps: [timeStep(intensity(effort), piece), timeStep('rest', 60 + phase * 15)] },
            { repeat: 1, steps: [timeStep('easy', 180)] },
          ],
          why: `Short intervals build speed for ${goal}.`,
        };
      } else if (shifted === 2) {
        draft = {
          blocks: [
            { repeat: 1, steps: [timeStep('easy', 240)] },
            {
              repeat: 3 + phase,
              steps: [timeStep(intensity(phase === 0 ? 'steady' : 'threshold'), 30 + phase * 15), timeStep('rest', 60)],
            },
            { repeat: 1, steps: [timeStep('easy', 180)] },
          ],
          why: `Repeated short efforts practice holding a strong pace${distance ? ` over ${distance}` : ''} for ${goal}.`,
        };
      } else {
        draft = {
          blocks: [
            { repeat: 1, steps: [timeStep('easy', 600 + phase * 120)] },
            { repeat: 3, steps: [timeStep(intensity('steady'), 30), timeStep('easy', 60)] },
          ],
          why: `Easy paddling with short controlled pickups builds the base for ${goal}.`,
        };
      }
    } else if (request.kind === 'endurance') {
      const finalSeconds = clamp(target, 1200, 3600);
      const startSeconds = Math.min(900, finalSeconds);
      const length = Math.round((startSeconds + (finalSeconds - startSeconds) * progress) / 60) * 60;
      if (shifted === 1) {
        draft = {
          blocks: [
            { repeat: 1, steps: [timeStep('easy', 300)] },
            {
              repeat: 3,
              steps: [timeStep(intensity(phase === 2 ? 'threshold' : 'steady'), 180 + phase * 120), timeStep('easy', 90)],
            },
            { repeat: 1, steps: [timeStep('easy', 180)] },
          ],
          why: `Steady intervals build endurance for ${goal}.`,
        };
      } else if (shifted === 2) {
        draft = {
          blocks: [{ repeat: 1, steps: [timeStep('easy', 900 + phase * 180)] }],
          why: `An easy recovery paddle supports progress toward ${goal}.`,
        };
      } else {
        draft = {
          blocks: [{ repeat: 1, steps: [timeStep(intensity(phase === 0 ? 'easy' : 'steady'), length)] }],
          why: `Continuous paddling gradually builds toward ${goal}.`,
        };
      }
    } else {
      const effort: AiEffort = shifted === 0 ? 'easy' : shifted === 1 ? 'steady' : 'easy';
      draft =
        shifted === 1 && request.kind === 'general'
          ? {
              blocks: [
                { repeat: 1, steps: [timeStep('easy', 300)] },
                { repeat: 3 + phase, steps: [timeStep(intensity('steady'), 120), timeStep('easy', 60)] },
                { repeat: 1, steps: [timeStep('easy', 180)] },
              ],
              why: `Steady intervals work toward ${goal}.`,
            }
          : {
              blocks: [{ repeat: 1, steps: [timeStep(intensity(effort), 900 + phase * 180 + (shifted === 1 ? 120 : 0))] }],
              why:
                request.kind === 'habit'
                  ? `A manageable session ${request.daysPerWeek} time${request.daysPerWeek === 1 ? '' : 's'} a week builds toward ${goal}.`
                  : `A ${effort} session works toward ${goal}.`,
            };
    }

    // Keep later sessions close to the athlete's recent training length.
    const maxMinutes = load.maxSessionMinutes;
    const seconds = draftSeconds(draft);
    if (maxMinutes != null && maxMinutes > 0) {
      const cap = Math.max(60, maxMinutes * 60 * (index === 0 ? 1 : 1 + progress * 0.2));
      if (seconds * factor > cap) factor = cap / seconds;
    }
    if (factor !== 1) draft = scaleDraft(draft, factor);
    draft.why = draft.why.slice(0, 400);
    drafts.push(draft);
  }
  return drafts;
}

function firstSessionError(draft: AiWorkoutDraft, context: WorkoutBuildContext): string | null {
  const threshold = context.load.thresholdPaceSecondsPer500m ?? null;
  const converted = convertAiDraft(draft, { id: 'plancheck1', thresholdPaceSecondsPer500m: threshold });
  if (!converted.ok) return converted.errors.map((error) => error.message).join(' ');
  const load = checkLoadLimits(converted.workout, {
    ...context.load,
    intensity: intensityForDraft(converted.draft, threshold),
  });
  return load.ok ? null : load.violations.map((item) => item.message).join(' ');
}

/** Finds an easy first session that fits today's load, preferring a session related to the goal. */
function safeFirstSession(
  preferred: AiWorkoutDraft,
  request: PlanRequest,
  context: WorkoutBuildContext
): AiWorkoutDraft | null {
  if (!firstSessionError(preferred, context)) return preferred;
  const threshold = context.load.thresholdPaceSecondsPer500m ?? null;
  const converted = convertAiDraft(preferred, { id: 'plancheck1', thresholdPaceSecondsPer500m: threshold });
  const originalSeconds = converted.ok ? workoutTotals(converted.workout).seconds ?? 600 : 600;
  const candidates = [0.75, 0.5, 0.25].map((factor) => Math.max(60, Math.round(originalSeconds * factor)));
  candidates.push(900, 600, 300, 180, 120, 60, 30, 10, 1);
  for (const seconds of candidates) {
    const candidate: AiWorkoutDraft = {
      blocks: [{ repeat: 1, steps: [timeStep('easy', Math.min(seconds, 7200))] }],
      why: `An easy start that fits today's training load, building toward ${goalPhrase(request)}.`.slice(0, 400),
    };
    if (!firstSessionError(candidate, context)) return candidate;
  }
  return null;
}

const EFFORT_ALIASES: Record<string, AiEffort> = {
  easy: 'easy',
  light: 'easy',
  recovery: 'easy',
  'warm-up': 'easy',
  warmup: 'easy',
  'cool-down': 'easy',
  cooldown: 'easy',
  steady: 'steady',
  moderate: 'steady',
  medium: 'steady',
  threshold: 'threshold',
  tempo: 'threshold',
  hard: 'hard',
  sprint: 'hard',
  fast: 'hard',
  rest: 'rest',
  pause: 'rest',
};

function normalizeDraft(input: unknown, request: PlanRequest, context: WorkoutBuildContext): AiWorkoutDraft {
  let raw = record(input);
  if (raw.draft != null) raw = record(raw.draft);
  else if (raw.workout != null) raw = record(raw.workout);
  const threshold = context.load.thresholdPaceSecondsPer500m ?? null;
  const blocks = list(raw.blocks).map((blockValue) => {
    const block = record(blockValue);
    return {
      repeat: block.repeat == null ? 1 : numeric(block.repeat),
      steps: list(block.steps).map((stepValue) => {
        const step = record(stepValue);
        const effortText = String(step.effort ?? step.intensity ?? '').trim().toLowerCase();
        const effort = EFFORT_ALIASES[effortText] ?? effortText;
        let endsBy = step.endsBy ?? (step.seconds != null ? 'time' : step.meters != null ? 'distance' : 'time');
        let amount = numeric(step.amount ?? step.seconds ?? step.meters ?? step.duration);
        if (endsBy === 'seconds') endsBy = 'time';
        if (endsBy === 'meters' || endsBy === 'metres') endsBy = 'distance';
        if (typeof amount === 'number' && Number.isFinite(amount)) amount = Math.round(amount);
        // Distance needs a known pace. Use the athlete's target or a conservative estimate otherwise.
        if (endsBy === 'distance' && threshold == null && typeof amount === 'number' && amount > 0) {
          const pace =
            request.distanceMeters && request.targetSeconds
              ? (request.targetSeconds / request.distanceMeters) * 500
              : 150;
          const paceFactor = effort === 'easy' ? 1.35 : effort === 'steady' ? 1.2 : effort === 'threshold' ? 1.1 : 1;
          endsBy = 'time';
          amount = Math.max(1, Math.round((amount / 500) * pace * paceFactor));
        }
        return { effort, endsBy, amount };
      }),
    };
  });
  const why =
    typeof raw.why === 'string' && raw.why.trim()
      ? raw.why.trim().slice(0, 400)
      : `A training session toward ${goalPhrase(request)}.`;
  const parsed = parseAiDraft({ blocks, why });
  if (!parsed.ok) {
    throw new AccountError(400, 'invalid_request', parsed.errors.map((error) => error.message).join(' '));
  }
  const converted = convertAiDraft(parsed.draft, {
    id: 'plancheck1',
    thresholdPaceSecondsPer500m: threshold,
  });
  if (!converted.ok) {
    throw new AccountError(400, 'invalid_request', converted.errors.map((error) => error.message).join(' '));
  }
  return parsed.draft;
}

/** Spreads representative workouts across the schedule, keeping the model's progression. */
function expandDrafts(drafts: AiWorkoutDraft[], count: number): AiWorkoutDraft[] {
  if (drafts.length === count) return drafts;
  if (drafts.length > count) {
    return Array.from({ length: count }, (_, index) => drafts[Math.floor((index * drafts.length) / count)]);
  }
  if (drafts.length <= 3) return Array.from({ length: count }, (_, index) => drafts[index % drafts.length]);
  const phases = 3;
  const groups = Array.from({ length: phases }, (_, phase) =>
    drafts.slice(Math.floor((phase * drafts.length) / phases), Math.floor(((phase + 1) * drafts.length) / phases))
  );
  return Array.from({ length: count }, (_, index) => {
    const phase = Math.min(phases - 1, Math.floor((index * phases) / count));
    const start = Math.ceil((phase * count) / phases);
    const group = groups[phase];
    return group[(index - start) % group.length];
  });
}

function isRelevant(drafts: AiWorkoutDraft[], request: PlanRequest): boolean {
  if (drafts.length < 2 && request.count > 1) return false;
  const steps = drafts.flatMap((draft) => draft.blocks.flatMap((block) => block.steps));
  if (request.kind === 'sprint') {
    // A speed goal needs some repeated, shorter efforts.
    return drafts.some((draft) =>
      draft.blocks.some(
        (block) =>
          block.repeat >= 2 &&
          block.steps.some(
            (step) =>
              step.effort !== 'rest' &&
              step.effort !== 'easy' &&
              (step.endsBy === 'time' ? step.amount <= 300 : step.amount <= 1000)
          )
      )
    );
  }
  if (request.kind === 'endurance') {
    return steps.some((step) => step.effort !== 'rest' && (step.endsBy === 'time' ? step.amount >= 480 : step.amount >= 1000));
  }
  return true;
}

const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    blocks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          repeat: { type: 'integer', description: 'Number of repetitions, from 1 to 20.' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                effort: { type: 'string', enum: ['easy', 'steady', 'threshold', 'hard', 'rest'] },
                endsBy: { type: 'string', enum: ['time', 'distance'] },
                amount: { type: 'integer', description: 'Whole seconds when endsBy is time; whole metres when endsBy is distance.' },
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
    why: { type: 'string', description: 'One short sentence explaining how this workout helps the athlete reach the goal.' },
  },
  required: ['blocks', 'why'],
  additionalProperties: false,
};

export const GENERATE_PLAN_TOOL: ModelTool = {
  name: 'write_plan',
  description:
    'Propose a workout plan. Give 6 representative workouts in order from the beginning to the end of the plan. Code expands them to the full schedule and waits for the athlete to accept.',
  inputSchema: {
    type: 'object',
    properties: {
      sessions: {
        type: 'array',
        description: 'Six representative workouts, ordered from the start to the end of the plan. Alternate easier and goal-specific workouts.',
        items: {
          type: 'object',
          properties: { draft: DRAFT_SCHEMA },
          required: ['draft'],
          additionalProperties: false,
        },
      },
    },
    required: ['sessions'],
    additionalProperties: false,
  },
};

function systemPrompt(request: PlanRequest): string {
  return `You are the PaddleERG coach. Create a workout plan for the athlete's goal.
The athlete has already answered the scheduling questions. Do not ask more questions.
Call write_plan now with 6 representative workouts, ordered from the beginning to the end of the plan.
The first two workouts are the beginning, the next two the middle, and the last two the end.
Within each pair, alternate an easier workout and a workout specific to the goal. Code expands these to ${request.count} sessions.
Make every workout relevant to the goal. For a short, fast distance goal, include short intervals with rests that build toward the target time.
For a long distance goal, gradually increase continuous paddling. For a habit goal, use manageable regular sessions.
If the athlete asked for a change, apply that change to the previous plan.
Each step uses effort easy, steady, threshold, hard or rest; endsBy time or distance; and amount in whole seconds or metres.
Prefer time-based steps. Rest steps must end by time. Do not set paces, heart rates, names or IDs.
The first workout must fit today's allowed load. If the athlete is new, start with an easy or steady workout of at most 30 minutes.
Example draft: {"blocks":[{"repeat":1,"steps":[{"effort":"easy","endsBy":"time","amount":300}]},{"repeat":4,"steps":[{"effort":"steady","endsBy":"time","amount":60},{"effort":"rest","endsBy":"time","amount":60}]}],"why":"Short intervals build speed."}
The plan is only a proposal until the athlete accepts it.
Do not mention names, emails, account IDs, birth year, Strava, devices, or second-by-second data.`;
}

function textPlan(text: string): unknown {
  const cleaned = text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const parsed = record(cleaned.slice(start, end + 1));
  if (parsed.arguments != null || parsed.input != null) return parsed.arguments ?? parsed.input;
  return parsed;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Plan generation timed out')), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface GeneratedPlan {
  plan: PlanView | null;
  text: string;
  inputTokens: number;
  outputTokens: number;
  fallback: boolean;
  modelFailed: boolean;
}

export async function generatePlan(
  userId: string,
  history: readonly ChatLine[],
  model: ModelClient
): Promise<GeneratedPlan> {
  const request = readPlanRequest(history);
  const context = await loadWorkoutBuildContext(userId);
  const fallback = fallbackPlanDrafts(request, context);
  const system = systemPrompt(request);
  let inputTokens = 0;
  let outputTokens = 0;
  let modelFailed = false;

  const training = {
    recentTraining: context.model.recentTraining.slice(0, 6),
    allowedLoad: context.model.allowedLoad,
    thresholdPaceSecondsPer500m: context.load.thresholdPaceSecondsPer500m ?? null,
  };
  let previous: AiWorkoutDraft[] = [];
  if (request.changes.length) {
    const saved = await readPlanForCoach(userId);
    if (saved) {
      const indexes = [...new Set([0, 1, Math.floor(saved.sessions.length / 2), saved.sessions.length - 1])];
      previous = indexes.flatMap((index) => (saved.sessions[index] ? [saved.sessions[index].draft] : []));
    }
  }
  const details = {
    goal: request.goal,
    weeks: request.weeks ?? 'No set date; start with 8 weeks',
    daysPerWeek: request.daysPerWeek,
    changes: request.changes.slice(-4),
    training,
    ...(previous.length ? { previousWorkouts: previous } : {}),
  };
  if (containsPrivateData(details)) {
    details.previousWorkouts = [];
    if (containsPrivateData(details)) {
      details.training = { ...training, recentTraining: [] };
    }
  }
  const messages: ModelChatMessage[] = [
    { role: 'user', text: 'The athlete opened this chat to create a plan from a goal.' },
    ...history.map((message): ModelChatMessage => ({ role: message.role, text: message.text })),
    { role: 'user', text: `Create the plan now. Planning details: ${JSON.stringify(details)}` },
  ];

  const save = async (drafts: AiWorkoutDraft[]): Promise<PlanView | null> => {
    const first = safeFirstSession(drafts[0], request, context);
    if (!first) return null;
    return writeProposedPlan(userId, {
      goal: request.goal,
      weeks: request.weeks,
      daysPerWeek: request.daysPerWeek,
      sessions: [first, ...drafts.slice(1)].map((draft) => ({ draft })),
    });
  };

  const started = Date.now();
  const canSend = !containsPrivateData(details);
  for (let attempt = 0; canSend && attempt < 2; attempt++) {
    const remaining = 40_000 - (Date.now() - started);
    if (remaining < 3_000) break;
    try {
      const reply = await withTimeout(
        model.completeChat
          ? model.completeChat({ system, messages, tools: [GENERATE_PLAN_TOOL] })
          : model.complete({ system, user: JSON.stringify(messages) }).then((result) => ({ ...result, toolCalls: [] })),
        Math.min(25_000, remaining)
      );
      inputTokens += reply.inputTokens;
      outputTokens += reply.outputTokens;
      try {
        const call =
          reply.toolCalls.find((item) => item.name === 'write_plan') ??
          reply.toolCalls.find((item) => item.name === 'write_workouts');
        const input = record(call ? call.input : textPlan(reply.text));
        let sessions = list(input.sessions ?? input.workouts ?? input.drafts);
        if (!sessions.length && input.draft != null) sessions = [input];
        if (!sessions.length) throw new AccountError(400, 'invalid_request', 'Call write_plan with a sessions list.');
        const drafts: AiWorkoutDraft[] = [];
        const errors: string[] = [];
        for (const session of sessions.slice(0, PLAN_LIMITS.sessions)) {
          try {
            drafts.push(normalizeDraft(session, request, context));
          } catch (error) {
            errors.push(error instanceof Error ? error.message : 'Invalid workout');
          }
        }
        if (errors.length > drafts.length || !drafts.length) {
          throw new AccountError(400, 'invalid_request', errors.slice(0, 3).join(' ') || 'No valid workouts.');
        }
        if (!isRelevant(drafts, request)) {
          throw new AccountError(400, 'invalid_request', `The workouts must be specific to the goal: ${request.goal}`);
        }
        const expanded = expandDrafts(drafts, request.count);
        const plan = await save(expanded);
        if (!plan) break;
        return {
          plan,
          text: `Here is a plan for your goal: ${goalSentence(request)} Accept the plan to put it on Home, or ask for a change.`,
          inputTokens,
          outputTokens,
          fallback: false,
          modelFailed,
        };
      } catch (error) {
        if (!(error instanceof AccountError) || error.code !== 'invalid_request') throw error;
        console.log(JSON.stringify({ event: 'ai_plan_invalid', attempt: attempt + 1 }));
        messages.push({
          role: 'user',
          text: `That plan could not be used: ${error.message.slice(0, 300)} Call write_plan again with 6 valid workouts specific to the goal.`,
        });
      }
    } catch (error) {
      if (error instanceof AccountError && error.code !== 'invalid_request') throw error;
      modelFailed = true;
      console.log(
        JSON.stringify({
          event: 'ai_plan_model_error',
          attempt: attempt + 1,
          errorName: error instanceof Error ? error.name : 'unknown',
        })
      );
      // A failed or timed-out model call goes straight to the fallback plan.
      break;
    }
  }

  const plan = await save(fallback);
  if (!plan) {
    const reason = firstSessionError(fallback[0], context);
    return {
      plan: null,
      text: `Today's training limits prevent a new plan from starting now.${reason ? ` ${reason}` : ''} Try again after some rest.`,
      inputTokens,
      outputTokens,
      fallback: true,
      modelFailed,
    };
  }
  return {
    plan,
    text: `Here is a suggested plan for your goal: ${goalSentence(request)} Accept the plan to put it on Home, or ask for a change.`,
    inputTokens,
    outputTokens,
    fallback: true,
    modelFailed,
  };
}
