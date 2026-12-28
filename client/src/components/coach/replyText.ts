/** The chat history keeps the question the athlete was asked. */
export function assistantReplyText(reply: {
  text: string;
  question?: { prompt: string } | null;
}): string {
  const text = reply.text.trim();
  const prompt = reply.question?.prompt.trim();
  if (!prompt) return text || 'Done.';
  if (!text || text.includes(prompt)) return text || prompt;
  return `${text}\n${prompt}`;
}