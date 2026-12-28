export interface ChatQuestion {
  prompt: string;
  choices: string[];
  allowFreeform: boolean;
}

export interface ChatLine {
  role: 'user' | 'assistant';
  text: string;
}

const GOAL_QUESTION: ChatQuestion = {
  prompt: 'What kind of goal do you want to set?',
  choices: [
    'Finish a set distance, such as 5 km',
    'Paddle a set number of days each week',
    'Prepare for an event or race',
    'Build a steady training habit',
  ],
  allowFreeform: false,
};

const WORKOUT_QUESTION: ChatQuestion = {
  prompt: 'What kind of session do you want?',
  choices: [
    'An easy steady paddle',
    'Intervals with rests',
    'A longer endurance session',
    'A short workout for today',
  ],
  allowFreeform: false,
};

const PLAN_TIME_QUESTION: ChatQuestion = {
  prompt: 'How long do you have to reach this goal?',
  choices: ['About 4 weeks', 'About 8 weeks', 'About 12 weeks', 'No set date'],
  allowFreeform: true,
};

const PLAN_FREQ_QUESTION: ChatQuestion = {
  prompt: 'How many days a week can you train?',
  choices: ['Two times a week', 'Three times a week', 'Four times a week', 'Five times a week'],
  allowFreeform: true,
};

const WORKOUT_REST_QUESTION: ChatQuestion = {
  prompt: 'How long should the rest be between rounds?',
  choices: ['30 seconds', '1 minute', '1 minute easy', '2 minutes'],
  allowFreeform: true,
};

export const ASK_QUESTION_TOOL = {
  name: 'ask_question',
  description:
    'Ask the athlete one clarifying question. Prefer 3 to 5 multiple-choice answers. Set allowFreeform only when the choices cannot capture the answer.',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string' },
      choices: { type: 'array', items: { type: 'string' } },
      allowFreeform: { type: 'boolean' },
    },
    required: ['prompt'],
    additionalProperties: false,
  },
};

function cleanChoice(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().slice(0, 120);
  return text || null;
}

/** Reads a question the model asked. Returns null when the payload is not usable. */
export function parseChatQuestion(input: unknown): ChatQuestion | null {
  if (!input || typeof input !== 'object') return null;
  const body = input as { prompt?: unknown; choices?: unknown; allowFreeform?: unknown };
  if (typeof body.prompt !== 'string') return null;
  const prompt = body.prompt.trim().slice(0, 280);
  if (!prompt) return null;
  const choices = Array.isArray(body.choices)
    ? body.choices.map(cleanChoice).filter((choice): choice is string => Boolean(choice)).slice(0, 6)
    : [];
  const allowFreeform = body.allowFreeform === true || choices.length < 2;
  if (!allowFreeform && choices.length < 2) return null;
  return { prompt, choices, allowFreeform };
}

export type ChatIntent = 'goal' | 'workout' | 'plan';

export function fallbackQuestion(intent: ChatIntent, messages: readonly ChatLine[] = []): ChatQuestion {
  if (intent === 'workout') return workoutFallbackQuestion(messages);
  if (intent === 'plan') return planFallbackQuestion(messages);
  return GOAL_QUESTION;
}

function userText(messages: readonly ChatLine[]): string {
  return messages
    .filter((message) => message.role === 'user')
    .map((message) => message.text)
    .join('\n');
}

export function hasPlanTimeframe(text: string): boolean {
  return /\b(\d+\s*(week|weeks|month|months)|this summer|this winter|no set date|about \d+)\b/i.test(text);
}

export function hasPlanFrequency(text: string): boolean {
  return /\b((\d+|one|two|three|four|five|six|seven)\s*(times|days)\s*(a|per)\s*week|once a week|daily)\b/i.test(
    text
  );
}

/** An answer typed in response to a plan question counts, even when it uses different wording. */
export function answeredPlanQuestion(messages: readonly ChatLine[], index: number): 'time' | 'frequency' | null {
  const message = messages[index];
  const previous = messages[index - 1];
  if (message?.role !== 'user' || previous?.role !== 'assistant' || !message.text.trim()) return null;
  if (previous.text.includes(PLAN_TIME_QUESTION.prompt)) return 'time';
  if (previous.text.includes(PLAN_FREQ_QUESTION.prompt)) return 'frequency';
  if (previous.text.trim() === 'Choose the answer that fits?') {
    const earlier = messages.slice(0, index - 1);
    return planDetails(earlier).time ? 'frequency' : 'time';
  }
  return null;
}

function planDetails(messages: readonly ChatLine[]): { time: boolean; frequency: boolean } {
  const text = userText(messages);
  let time = hasPlanTimeframe(text);
  let frequency = hasPlanFrequency(text);
  messages.forEach((_, index) => {
    const answered = answeredPlanQuestion(messages, index);
    if (answered === 'time') time = true;
    if (answered === 'frequency') frequency = true;
  });
  return { time, frequency };
}

export function planFallbackQuestion(messages: readonly ChatLine[]): ChatQuestion {
  const details = planDetails(messages);
  if (!details.time) return PLAN_TIME_QUESTION;
  if (!details.frequency) return PLAN_FREQ_QUESTION;
  return PLAN_TIME_QUESTION;
}

/** A plan needs a timeframe and a weekly frequency before workouts can be proposed. */
export function planNeedsClarification(messages: readonly ChatLine[]): boolean {
  const lastUserIndex = [...messages].map((message) => message.role).lastIndexOf('user');
  if (lastUserIndex < 0) return false;
  const details = planDetails(messages);
  return !details.time || !details.frequency;
}

export function asksForIntervals(text: string): boolean {
  return /\b(intervals?|rounds?\s+of)\b/i.test(text);
}

export function hasWorkoutRest(text: string): boolean {
  return (
    /\b(rest|recover|recovery|between rounds)\b/i.test(text) ||
    /\b\d+\s*(seconds?|minutes?|mins?)\s+easy\b/i.test(text)
  );
}

export function workoutFallbackQuestion(messages: readonly ChatLine[]): ChatQuestion {
  const text = userText(messages);
  if (asksForIntervals(text) && !hasWorkoutRest(text)) return WORKOUT_REST_QUESTION;
  return WORKOUT_QUESTION;
}

/** Interval sessions need a rest length before a workout can be proposed. */
export function workoutNeedsClarification(messages: readonly ChatLine[]): boolean {
  if (needsClarification(messages)) return true;
  const lastUserIndex = [...messages].map((message) => message.role).lastIndexOf('user');
  if (lastUserIndex < 0) return false;
  const text = userText(messages);
  return asksForIntervals(text) && !hasWorkoutRest(text);
}

export function isVagueChatText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  const words = trimmed.split(/\s+/);
  if (trimmed.length < 12) return true;
  if (words.length <= 2 && trimmed.length < 28) return true;
  return /^(help( me)?|hi|hello|goal|workout|something|idk|i don'?t know|please|make a workout|set a goal)\b/i.test(
    trimmed
  ) && trimmed.length < 40;
}

/** True when the latest athlete message is too vague to save a goal or workout. */
export function needsClarification(messages: readonly ChatLine[]): boolean {
  const lastUserIndex = [...messages].map((message) => message.role).lastIndexOf('user');
  if (lastUserIndex < 0) return false;
  const last = messages[lastUserIndex];
  if (!last || !isVagueChatText(last.text)) return false;
  const previous = messages[lastUserIndex - 1];
  if (previous?.role === 'assistant' && previous.text.includes('?')) return false;
  return true;
}
