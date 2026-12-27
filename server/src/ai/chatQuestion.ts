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

export function fallbackQuestion(intent: 'goal' | 'workout'): ChatQuestion {
  return intent === 'workout' ? WORKOUT_QUESTION : GOAL_QUESTION;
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
