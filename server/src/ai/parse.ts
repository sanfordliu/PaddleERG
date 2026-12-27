import { explanationReply, type ExplanationReply } from './schema';
import { containsPrivateData } from './privacy';

export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Reply was not JSON');
  return JSON.parse(trimmed.slice(start, end + 1));
}

export function parseExplanation(text: string): ExplanationReply {
  const parsed = explanationReply.parse(extractJson(text));
  if (containsPrivateData(parsed)) throw new Error('Reply included private data');
  return parsed;
}
