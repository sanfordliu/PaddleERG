import type { OtherTraining } from '@paddleerg/shared';
import type { WorkoutModelContext } from './workoutContext';

const SYSTEM = `You pick today's paddle-erg workout from a short list. Code already removed unsuitable workouts and set every pace.
Reply in plain text, not JSON. The first line must be exactly one label: A, B, C, D or E. The next one or two sentences are the reason.
Do not invent another workout. Do not set a heart rate, pace, or any other training number.
Do not mention names, emails, account IDs, Strava, devices, or second-by-second data.`;

export interface TodayModelContext {
  feeling: WorkoutModelContext['feeling'];
  otherTraining: OtherTraining;
  goals: WorkoutModelContext['goals'];
  bands: WorkoutModelContext['bands'];
  ageRange: WorkoutModelContext['ageRange'];
  recentTraining: WorkoutModelContext['recentTraining'];
  allowedLoad: WorkoutModelContext['allowedLoad'];
  candidates: unknown[];
}

export function todayPrompt(context: TodayModelContext): { system: string; user: string } {
  return { system: SYSTEM, user: JSON.stringify(context) };
}

export function todayRepairPrompt(previous: string, error: string): { system: string; user: string } {
  return {
    system: SYSTEM,
    user: `The previous reply failed this check: ${error}. Reply again in plain text. First line one of A, B, C, D or E. Then one or two sentences.\nPrevious reply:\n${previous.slice(0, 1500)}`,
  };
}
