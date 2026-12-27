import { AI_LIMITS } from './limits';
import { BACKUP_MODEL_ID, DEFAULT_MODEL_ID } from './config';

/** US geo / on-demand prices in USD per 1M tokens, checked December 27, 2026. */
const PRICES: Record<string, { input: number; output: number }> = {
  [DEFAULT_MODEL_ID]: { input: 0.11, output: 0.55 },
  'anthropic.claude-haiku-5-5': { input: 0.11, output: 0.55 },
  [BACKUP_MODEL_ID]: { input: 0.15, output: 0.65 },
};

const FALLBACK = { input: 0.15, output: 0.65 };

export function priceOf(modelId: string): { input: number; output: number } {
  return PRICES[modelId] ?? FALLBACK;
}

/** Micros: 1 USD = 1,000,000. Prices above are USD per 1M tokens, so tokens * price = micros. */
export function costMicros(modelId: string, inputTokens: number, outputTokens: number): number {
  const { input, output } = priceOf(modelId);
  return Math.ceil(inputTokens * input + outputTokens * output);
}

/** Highest cost of one call, including the allowed retry. */
export function reserveMicros(modelId: string): number {
  return (
    costMicros(modelId, AI_LIMITS.maxInputTokens, AI_LIMITS.maxOutputTokens) * AI_LIMITS.attempts
  );
}
