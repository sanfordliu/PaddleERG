/** Starting limits from the AI coach plan. Counts live in the database. */
export const AI_LIMITS = {
  callsPerUserPerDay: 30,
  userMonthMicros: 1_000_000,
  appMonthMicros: 5_000_000,
  maxInputTokens: 8_000,
  maxOutputTokens: 3_000,
  /** One retry after a slow, failed or invalid call. */
  attempts: 2,
  lockMs: 60_000,
} as const;

export function utcDay(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function utcMonth(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 7);
}

export function nextUtcDay(now = Date.now()): string {
  const date = new Date(now);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1))
    .toISOString()
    .slice(0, 10);
}

export function nextUtcMonth(now = Date.now()): string {
  const date = new Date(now);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

export const CHAT_LIMITS = {
  maxSteps: 12,
  maxInputTokens: 24_000,
  maxOutputTokens: 6_000,
  // Lightsail closes requests after about 60 seconds.
  timeoutMs: 55_000,
  reasoningTimeoutMs: 24_000,
  directPlanTimeoutMs: 20_000,
  fallbackReserveMs: 18_000,
  minimumTimeForReasoningMs: 30_000,
  lockMs: 90_000,
} as const;

/** Conservative token estimate. Real usage from the model replaces it after the call. */
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3);
}
