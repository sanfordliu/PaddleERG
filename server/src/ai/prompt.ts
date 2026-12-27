import type { BandExplainBody } from './schema';

const SYSTEM = `You explain paddle-erg training bands. Code already calculated every number. Do not invent or change any heart rate or pace value. Reply with JSON only, no markdown, in this shape:
{"meaning":"...","basedOn":"...","improve":"...","oddWorkout":null}
meaning: what the bands mean for training.
basedOn: what they are based on, including estimates and labels.
improve: what would make them more reliable.
oddWorkout: a short note only if a summary looks inconsistent; otherwise null. Never tell the app to exclude a workout. Only the athlete can do that.
Use plain language. Do not mention names, emails, account IDs, Strava, devices, or second-by-second data.`;

export function bandExplainPrompt(input: BandExplainBody): { system: string; user: string } {
  return { system: SYSTEM, user: JSON.stringify(input) };
}

export function repairPrompt(previous: string, error: string): { system: string; user: string } {
  return {
    system: SYSTEM,
    user: `The previous reply was not valid (${error}). Reply again with JSON only.\nPrevious reply:\n${previous.slice(0, 1500)}`,
  };
}
