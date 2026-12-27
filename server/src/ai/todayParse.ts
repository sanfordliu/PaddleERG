import { TODAY_LABELS, type TodayLabel } from '@paddleerg/shared';
import { containsPrivateData } from './privacy';

const TRAINING_NUMBERS =
  /\b(\d{2,3}\s*bpm|heart\s*rate|max(?:imum)?\s*hr|\d:\d{2}\s*(?:\/|per)\s*500|pace\s*(?:of|at)\s*\d)/i;

export interface TodayPickReply {
  label: TodayLabel;
  reason: string;
}

export function parseTodayPick(text: string, allowed: readonly TodayLabel[]): TodayPickReply {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Reply was empty');
  const lines = trimmed.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const first = lines[0] ?? '';
  const match = first.match(/^(?:label\s*[:.]?\s*)?([A-E])\b/i) ?? trimmed.match(/\b([A-E])\b/);
  const label = match?.[1]?.toUpperCase() as TodayLabel | undefined;
  if (!label || !TODAY_LABELS.includes(label) || !allowed.includes(label)) {
    throw new Error('Reply must be one of the labels A to E');
  }
  const reason = (lines.slice(1).join(' ') || first.replace(match![0], '').replace(/^[:.\-\s]+/, '')).trim();
  if (reason.length < 8 || reason.length > 400) throw new Error('Reason must be one or two sentences');
  const sentences = reason.split(/[.!?]+/).map((part) => part.trim()).filter(Boolean);
  if (sentences.length > 2) throw new Error('Reason must be one or two sentences');
  if (containsPrivateData(reason)) throw new Error('Reply included private data');
  if (TRAINING_NUMBERS.test(reason)) throw new Error('Reply set a heart rate or pace number');
  return { label, reason };
}
