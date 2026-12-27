import { AccountError } from '../account/errors';
import { getAccountStore } from '../account/store';
import { getAiConfig, isAiConfigured } from './config';
import { AI_LIMITS, estimateTokens } from './limits';
import { getModelClient } from './model';
import { parseExplanation } from './parse';
import { assertNoPrivateData } from './privacy';
import { bandExplainPrompt, repairPrompt } from './prompt';
import { costMicros } from './prices';
import type { BandExplainBody, ExplanationReply } from './schema';
import { reserveCall, settleCall } from './spend';

export interface ExplainResult {
  explanation: ExplanationReply | null;
  notice: string | null;
}

function logAi(fields: Record<string, unknown>) {
  console.log(JSON.stringify({ event: 'ai_call', ...fields }));
}

async function invoke(system: string, user: string) {
  const model = getModelClient();
  let lastError: unknown;
  for (let attempt = 0; attempt < AI_LIMITS.attempts; attempt++) {
    try {
      return await model.complete({ system, user });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Model failed');
}

export async function explainBands(userId: string, input: BandExplainBody): Promise<ExplainResult> {
  if (!isAiConfigured()) {
    throw new AccountError(503, 'ai_off', 'AI is switched off');
  }
  const store = getAccountStore();
  if (!(await store.getAiConsent(userId))) {
    throw new AccountError(403, 'ai_consent', 'Turn on AI explanations first');
  }
  try {
    assertNoPrivateData(input);
  } catch {
    throw new AccountError(400, 'invalid_request', 'The request is not valid');
  }
  const prompt = bandExplainPrompt(input);
  const inputTokens = estimateTokens(prompt.system) + estimateTokens(prompt.user);
  if (inputTokens > AI_LIMITS.maxInputTokens) {
    throw new AccountError(400, 'invalid_request', 'The request is too large');
  }

  const { modelId } = getAiConfig();
  const reserved = await reserveCall(userId, modelId);
  const started = Date.now();
  let actual = 0;
  let result: ExplainResult = {
    explanation: null,
    notice: 'AI is unavailable right now',
  };
  let outcome = 'unavailable';
  let usedIn = 0;
  let usedOut = 0;

  try {
    let reply = await invoke(prompt.system, prompt.user);
    usedIn += reply.inputTokens;
    usedOut += reply.outputTokens;
    try {
      result = { explanation: parseExplanation(reply.text), notice: null };
      outcome = 'ok';
    } catch (error) {
      const repair = repairPrompt(reply.text, error instanceof Error ? error.message : 'invalid');
      reply = await invoke(repair.system, repair.user);
      usedIn += reply.inputTokens;
      usedOut += reply.outputTokens;
      try {
        result = { explanation: parseExplanation(reply.text), notice: null };
        outcome = 'repaired';
      } catch {
        result = { explanation: null, notice: 'AI is unavailable right now' };
        outcome = 'invalid';
      }
    }
    usedIn = Math.min(usedIn, AI_LIMITS.maxInputTokens * AI_LIMITS.attempts);
    usedOut = Math.min(usedOut, AI_LIMITS.maxOutputTokens * AI_LIMITS.attempts);
    actual = costMicros(modelId, usedIn, usedOut);
  } catch {
    result = { explanation: null, notice: 'AI is unavailable right now' };
    outcome = 'unavailable';
    // The model may already have billed the reserved tokens.
    actual = reserved;
  } finally {
    await settleCall(userId, reserved, actual);
    logAi({
      feature: 'band_explain',
      model: modelId,
      inputTokens: usedIn,
      outputTokens: usedOut,
      costMicros: actual,
      durationMs: Date.now() - started,
      result: outcome,
    });
  }
  return result;
}
