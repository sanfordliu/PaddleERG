/** True while the assistant reply is still in progress and has no spoken text yet. */
export function assistantReplyWaiting(message: {
  role?: string;
  status?: { type?: string } | null;
  content?: readonly { type?: string; text?: string }[];
}): boolean {
  if (message.role !== 'assistant' || message.status?.type !== 'running') return false;
  return !(message.content ?? []).some((part) => part.type === 'text' && part.text?.trim());
}
