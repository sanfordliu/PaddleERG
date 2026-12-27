import { parseAiDraft, type AiWorkoutDraft } from '@paddleerg/shared';
import { extractJson } from './parse';
import { containsPrivateData } from './privacy';
import { aiWorkoutsReply } from './workoutSchema';

const TRAINING_NUMBERS =
  /\b(\d{2,3}\s*bpm|heart\s*rate|max(?:imum)?\s*hr|\d:\d{2}\s*(?:\/|per)\s*500|pace\s*(?:of|at)\s*\d)/i;

export function parseWorkoutDrafts(text: string): AiWorkoutDraft[] {
  const parsed = aiWorkoutsReply.parse(extractJson(text));
  if (containsPrivateData(parsed)) throw new Error('Reply included private data');
  for (const draft of parsed.workouts) {
    if (TRAINING_NUMBERS.test(draft.why)) throw new Error('Reply set a heart rate or pace number');
    const checked = parseAiDraft(draft);
    if (!checked.ok) {
      throw new Error(checked.errors.map((e) => `${e.path}: ${e.message}`).join(' '));
    }
  }
  return parsed.workouts;
}
