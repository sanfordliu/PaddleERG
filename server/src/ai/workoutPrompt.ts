import { AI_WORKOUT_LIMITS } from '@paddleerg/shared';
import type { WorkoutModelContext } from './workoutContext';

const SYSTEM = `You design paddle-erg workouts. Code sets every pace, name, ID and total. Do not set a heart rate, pace, or any other training number.
Reply with JSON only, no markdown, in this shape:
{"workouts":[{"blocks":[{"repeat":1,"steps":[{"effort":"easy","endsBy":"time","amount":480}]}],"why":"..."},{"blocks":[...],"why":"..."},{"blocks":[...],"why":"..."}]}
Return exactly ${AI_WORKOUT_LIMITS.drafts} workouts.
effort must be easy, steady, threshold, hard or rest.
endsBy must be time or distance. Time is seconds. Distance is metres. Rest must end by time.
Do not use strokes, manual ends, or repeats inside repeats.
At most ${AI_WORKOUT_LIMITS.blocks} blocks, ${AI_WORKOUT_LIMITS.stepsPerBlock} steps per block, ${AI_WORKOUT_LIMITS.repeat} repeats, and 2 hours.
Fit today's allowed load, confirmed goals, and recent training. Prefer the athlete's liked workouts and avoid disliked ones.
why: one short sentence. Do not mention names, emails, account IDs, Strava, devices, or second-by-second data.`;

export function workoutPrompt(context: WorkoutModelContext): { system: string; user: string } {
  return { system: SYSTEM, user: JSON.stringify(context) };
}

export function workoutRepairPrompt(previous: string, error: string): { system: string; user: string } {
  return {
    system: SYSTEM,
    user: `The previous reply failed these checks: ${error}. Reply again with JSON only and ${AI_WORKOUT_LIMITS.drafts} valid workouts that pass the size and load limits.\nPrevious reply:\n${previous.slice(0, 2500)}`,
  };
}
