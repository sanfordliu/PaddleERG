export interface ChatQuestion {
  prompt: string;
  choices: string[];
  allowFreeform: boolean;
}

export interface ChatLine {
  role: 'user' | 'assistant';
  text: string;
}

export const ASK_QUESTION_TOOL = {
  name: 'ask_question',
  description:
    'Display a question card to the athlete and end this turn. Use this tool for every clarifying question. Offer suggested answers when useful; the athlete can always type their own answer.',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'The question to show the athlete.' },
      choices: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 6,
        description: 'Optional suggested answers, up to 6.',
      },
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
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const body = value as { prompt?: unknown; choices?: unknown };
  if (typeof body.prompt !== 'string') return null;
  const prompt = body.prompt.trim().slice(0, 1000);
  if (!prompt) return null;
  let rawChoices: unknown = body.choices;
  if (typeof rawChoices === 'string') {
    try {
      rawChoices = JSON.parse(rawChoices) as unknown;
    } catch {
      rawChoices = [];
    }
  }
  const choices = Array.isArray(rawChoices)
    ? [...new Set(rawChoices.map(cleanChoice).filter((choice): choice is string => Boolean(choice)))].slice(0, 6)
    : [];
  return { prompt, choices, allowFreeform: true };
}

export type ChatIntent = 'goal' | 'workout' | 'plan';
