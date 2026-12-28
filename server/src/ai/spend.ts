import { AccountError } from '../account/errors';
import { getAccountStore } from '../account/store';
import { AI_LIMITS, nextUtcDay, nextUtcMonth, utcDay, utcMonth } from './limits';
import { reserveMicros } from './prices';

export interface AiUsageSnapshot {
  day: string;
  month: string;
  dayCalls: number;
  dayLimit: number;
  monthMicros: number;
  monthLimitMicros: number;
  dayResetsOn: string;
  monthResetsOn: string;
}

export async function readAiUsage(userId: string, now = Date.now()): Promise<AiUsageSnapshot> {
  const store = getAccountStore();
  const day = utcDay(now);
  const month = utcMonth(now);
  const usage = await store.getAiUsage(userId, day, month);
  return {
    day,
    month,
    dayCalls: usage.dayCalls,
    dayLimit: AI_LIMITS.callsPerUserPerDay,
    monthMicros: usage.monthMicros,
    monthLimitMicros: AI_LIMITS.userMonthMicros,
    dayResetsOn: nextUtcDay(now),
    monthResetsOn: nextUtcMonth(now),
  };
}

export async function reserveCall(
  userId: string,
  modelId: string,
  now = Date.now(),
  lockMs: number = AI_LIMITS.lockMs
) {
  const reserved = reserveMicros(modelId);
  await getAccountStore().reserveAiCall(userId, {
    day: utcDay(now),
    month: utcMonth(now),
    reservedMicros: reserved,
    userMonthLimit: AI_LIMITS.userMonthMicros,
    appMonthLimit: AI_LIMITS.appMonthMicros,
    dailyCalls: AI_LIMITS.callsPerUserPerDay,
    lockMs,
    now,
    dayResetsOn: nextUtcDay(now),
    monthResetsOn: nextUtcMonth(now),
  });
  return reserved;
}

export async function settleCall(
  userId: string,
  reservedMicros: number,
  actualMicros: number,
  now = Date.now()
) {
  await getAccountStore().settleAiCall(userId, {
    month: utcMonth(now),
    reservedMicros,
    actualMicros,
  });
}

export function limitError(kind: 'day' | 'user' | 'app', resetOn: string): AccountError {
  if (kind === 'day') {
    return new AccountError(
      429,
      'ai_limit',
      `You have used today's ${AI_LIMITS.callsPerUserPerDay} AI calls. They reset on ${resetOn}`
    );
  }
  if (kind === 'user') {
    return new AccountError(
      429,
      'ai_limit',
      `You have reached this month's $1 AI limit. It resets on ${resetOn}`
    );
  }
  return new AccountError(
    429,
    'ai_limit',
    `AI is paused because this month's app limit was reached. It resets on ${resetOn}`
  );
}
