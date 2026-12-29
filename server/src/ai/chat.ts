import { randomBytes } from 'crypto';
import { AI_WORKOUT_LIMITS, convertAiDraft, workoutTotals, type AiWorkoutDraft } from '@paddleerg/shared';
import { z } from 'zod';
import { AccountError } from '../account/errors';
import { getAccountStore } from '../account/store';
import { callMcpTool } from '../mcp/tools';
import { parseChatQuestion, type ChatQuestion } from './chatQuestion';
import {
  coachingSystem,
  coachingTools,
  conversionError,
  decode,
  draftForModel,
  isDegenerateText,
  minutes,
  missingOverviewPhases,
  parseTrainingGoal,
  parseTrainingRevision,
  planForModel,
  planSummary,
  proposePlan,
  record,
  resolvePhaseStarts,
  safeContext,
  trainingWorkoutTools,
  visibleText,
  workoutCoachingIssues,
  workoutInput,
  type TrainingGoalDraft,
} from './coaching';
import { fitWorkoutToTime } from './fitDuration';
import { getAiConfig, isAiConfigured } from './config';
import { AI_LIMITS, CHAT_LIMITS, estimateTokens } from './limits';
import { readPlanForCoach, type PlanChatTarget, type PlanView } from './plan';
import { proposeWorkout, readProposedWorkoutForCoach, type ProposedWorkoutView } from './proposedWorkout';
import { getModelClient, type ModelChatMessage, type ModelChatReply } from './model';
import { costMicros } from './prices';
import { assertNoPrivateData, containsPrivateData } from './privacy';
import { reserveCall, settleCall } from './spend';
import { loadWorkoutBuildContext } from './workoutContext';

const credentials = new Map<string, { userId: string; expiresAt: number }>();

export const chatBody = z.strictObject({
  intent: z.enum(['goal', 'workout', 'plan']),
  messages: z
    .array(
      z.strictObject({
        role: z.enum(['user', 'assistant']),
        text: z.string().max(4000),
      })
    )
    .min(1)
    .max(40),
  planMode: z.enum(['new', 'edit']).optional(),
  planId: z.string().min(8).max(64).optional(),
});

function planChatTarget(body: ChatBody): PlanChatTarget {
  if (body.intent !== 'plan' && body.intent !== 'goal') return { mode: 'legacy' };
  if (body.planMode === 'new') return { mode: 'new' };
  if (body.planMode === 'edit' && body.planId) return { mode: 'edit', planId: body.planId };
  return { mode: 'legacy' };
}

export type ChatBody = z.infer<typeof chatBody>;

function logAi(fields: Record<string, unknown>) {
  console.log(JSON.stringify({ event: 'ai_call', ...fields }));
}

/** Short-lived internal credential for one chat turn. The Settings MCP token is not used. */
export function mintChatCredential(userId: string, now = Date.now()): string {
  const token = randomBytes(24).toString('base64url');
  credentials.set(token, { userId, expiresAt: now + 180_000 });
  return token;
}

function userForChatCredential(token: string, now = Date.now()): string | null {
  const found = credentials.get(token);
  if (!found || found.expiresAt <= now) {
    credentials.delete(token);
    return null;
  }
  return found.userId;
}

async function withDeadline<T>(run: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(controller.signal),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          const error = new Error('Coaching chat timed out');
          error.name = 'TimeoutError';
          reject(error);
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Removes duplicate stored representations from library results sent to the coach. */
function compactWorkouts(result: unknown): unknown {
  const data = record(result);
  const compact = (value: unknown) => {
    const item = record(value);
    const workout = record(item.workout);
    const ai = record(item.ai);
    const totals = record(item.totals);
    return {
      id: item.id,
      name: workout.name,
      ...(ai.draft ? draftForModel(ai.draft as AiWorkoutDraft) : { blocks: workout.blocks }),
      totalMinutes: typeof totals.seconds === 'number' ? Math.round((totals.seconds / 60) * 100) / 100 : null,
    };
  };
  return {
    saved: Array.isArray(data.saved) ? data.saved.map(compact) : [],
    builtIn: Array.isArray(data.builtIn) ? data.builtIn.map(compact) : [],
  };
}

export async function takeChatTurn(userId: string, body: ChatBody) {
  if (!isAiConfigured()) {
    throw new AccountError(503, 'ai_off', 'AI is switched off');
  }
  const store = getAccountStore();
  if (!(await store.getAiConsent(userId))) {
    throw new AccountError(403, 'ai_consent', 'Turn on AI first');
  }

  const credential = mintChatCredential(userId);
  const actingUser = userForChatCredential(credential);
  if (actingUser !== userId) {
    throw new AccountError(401, 'unauthorized', 'Sign in again to continue');
  }

  try {
    assertNoPrivateData(body.messages);
  } catch {
    credentials.delete(credential);
    throw new AccountError(400, 'invalid_request', 'The request is not valid');
  }

  const { modelId } = getAiConfig();
  const reserved = await reserveCall(userId, modelId, Date.now(), CHAT_LIMITS.lockMs).catch((error: unknown) => {
    credentials.delete(credential);
    throw error;
  });
  const started = Date.now();
  let usedIn = 0;
  let usedOut = 0;
  let text = 'AI is unavailable right now';
  let outcome = 'unavailable';
  let question: ChatQuestion | null = null;
  let errorName = '';
  let errorMessage = '';
  const savedWorkoutIds: string[] = [];
  let proposedPlan: PlanView | null = null;
  let proposedWorkout: ProposedWorkoutView | null = null;
  let steps = 0;
  let degenerateReplies = 0;
  const modelCalls: Record<string, unknown>[] = [];

  const interrupted = (message: string): string => {
    if (proposedPlan) return 'Here is the proposed plan. You can accept it or ask for a change.';
    if (proposedWorkout) return 'Here is the proposed workout. You can save it or ask for a change.';
    return message;
  };

  try {
    const model = getModelClient();
    const [training, profile] = await Promise.all([
      loadWorkoutBuildContext(actingUser),
      callMcpTool(actingUser, 'read_athlete_profile', {}, false),
    ]);
    const context: Record<string, unknown> = {
      today: new Date(started).toISOString().slice(0, 10),
      savedGoal: training.model.goals?.text ?? null,
      profile,
      training: {
        recentTraining: training.model.recentTraining,
        // The athlete chooses the duration of AI workouts, so history-based duration limits
        // would conflict with the request to use all of their available time.
        allowedLoad: {
          newUser: training.model.allowedLoad.newUser,
          hardSessionsLast7Days: training.model.allowedLoad.hardSessionsLast7Days,
          hardAllowedToday: training.model.allowedLoad.hardAllowedToday,
        },
        thresholdPaceSecondsPer500m: training.load.thresholdPaceSecondsPer500m ?? null,
        baseline: training.model.baseline ?? null,
      },
    };
    let currentPlan: PlanView | null = null;
    const planTarget = planChatTarget(body);
    if (body.intent === 'plan' || body.intent === 'goal') {
      currentPlan = await readPlanForCoach(actingUser, planTarget);
      context.currentPlan = planForModel(currentPlan);
    } else if (body.intent === 'workout') {
      const previous = await readProposedWorkoutForCoach(actingUser);
      context.currentProposedWorkout = previous
        ? {
            status: previous.status,
            totalMinutes: previous.totalSeconds == null ? null : Math.round((previous.totalSeconds / 60) * 100) / 100,
            ...('draft' in previous && previous.draft
              ? draftForModel(previous.draft)
              : { blocks: 'blocks' in previous ? previous.blocks : [] }),
          }
        : null;
    }
    const threshold = training.load.thresholdPaceSecondsPer500m ?? null;
    const initialTools = coachingTools(body.intent, threshold != null, currentPlan != null);
    let tools = initialTools;
    let trainingGoal: TrainingGoalDraft | null = null;
    let retryWithoutReasoning = false;
    let continuedPlanning = false;
    let reviewedPhases = false;
    let questionRetryText = '';
    let retriedDirectPlan = false;
    const modelContext = safeContext(context) as Record<string, unknown>;
    const system = coachingSystem(body.intent, modelContext);

    // Bedrock conversations start with a user message. The screen's opening greeting is not needed.
    const messages: ModelChatMessage[] = body.messages
      .filter((message) => message.text.trim())
      .filter((message) => message.role !== 'assistant' || !isDegenerateText(message.text))
      .map((message) => ({ role: message.role, text: message.text }));
    const toolSize = estimateTokens(JSON.stringify(tools));
    const size = () => estimateTokens(system) + toolSize + estimateTokens(JSON.stringify(messages));
    while (messages.length > 1 && size() > CHAT_LIMITS.maxInputTokens) messages.shift();
    while (messages.length > 1 && messages[0].role === 'assistant') messages.shift();
    if (!messages.length || messages[0].role !== 'user') {
      messages.unshift({ role: 'user', text: 'Start of conversation.' });
    }

    text = interrupted('The coach could not finish this reply. Please try again.');
    for (let step = 0; step < CHAT_LIMITS.maxSteps; step++) {
      const remaining = CHAT_LIMITS.timeoutMs - (Date.now() - started);
      if (remaining <= 0) {
        const error = new Error('Coaching chat timed out');
        error.name = 'TimeoutError';
        throw error;
      }
      steps += 1;
      const lastMessage = messages[messages.length - 1];
      const confirmingProposal =
        lastMessage?.role === 'tool' &&
        (lastMessage.name === 'write_plan' || lastMessage.name === 'write_workouts') &&
        record(lastMessage.result).status === 'proposed';
      // Writing the goal and training overview does not require calculating workout durations.
      const draftingGoal = (body.intent === 'plan' || body.intent === 'goal') && !trainingGoal;
      const nemotron = modelId.includes('nemotron');
      // Nemotron's high reasoning often exceeds the request time when writing a full plan.
      const nemotronPlan = nemotron && (body.intent === 'plan' || body.intent === 'goal');
      const disableReasoning =
        retryWithoutReasoning ||
        confirmingProposal ||
        draftingGoal ||
        nemotronPlan ||
        (nemotron && remaining < CHAT_LIMITS.minimumTimeForReasoningMs);
      const limitReasoning =
        nemotron && !disableReasoning && step < CHAT_LIMITS.maxSteps - 1;
      // A direct planning response normally takes a few seconds. Stop an unusually long one
      // while there is still time to retry.
      const limitDirectPlan =
        nemotronPlan &&
        !retriedDirectPlan &&
        !proposedPlan &&
        step < CHAT_LIMITS.maxSteps - 1 &&
        remaining > CHAT_LIMITS.directPlanTimeoutMs;
      const callTimeout = limitReasoning
        ? Math.min(CHAT_LIMITS.reasoningTimeoutMs, remaining - CHAT_LIMITS.fallbackReserveMs)
        : limitDirectPlan
          ? CHAT_LIMITS.directPlanTimeoutMs
          : remaining;
      let reply: ModelChatReply;
      try {
        reply = await withDeadline(
          async (signal) =>
            model.completeChat
              ? model.completeChat({
                  system: trainingGoal
                    ? coachingSystem(body.intent, modelContext, trainingGoal)
                    : system,
                  messages,
                  tools,
                  maxTokens: CHAT_LIMITS.maxOutputTokens,
                  coachingIntent: body.intent,
                  ...(disableReasoning ? { disableReasoning: true } : {}),
                  ...(questionRetryText && lastMessage?.role === 'user'
                    ? { requiredTool: 'ask_question' }
                    : trainingGoal &&
                        (!proposedPlan ||
                          (lastMessage?.role === 'tool' &&
                            lastMessage.name === 'write_plan' &&
                            record(lastMessage.result).status === 'needs_revision')) &&
                        lastMessage?.role === 'tool' &&
                        ['write_training_goal', 'revise_training_goal', 'write_plan'].includes(lastMessage.name) &&
                        tools.some((tool) => tool.name === 'write_plan')
                      ? { requiredTool: 'write_plan' }
                      : {}),
                  signal,
                })
              : { ...(await model.complete({ system, user: JSON.stringify(messages) })), toolCalls: [] },
          callTimeout
        );
      } catch (error) {
        if ((limitReasoning || limitDirectPlan) && error instanceof Error && error.name === 'TimeoutError') {
          // Leave time for a direct response instead of letting reasoning consume the whole turn.
          retryWithoutReasoning = true;
          if (limitDirectPlan) retriedDirectPlan = true;
          modelCalls.push({
            stopReason: limitDirectPlan ? 'response_timeout' : 'reasoning_timeout',
            toolCalls: 0,
          });
          messages.push({
            role: 'user',
            text: 'Your previous response took too long and was not applied. Continue with the current step and send a concise response.',
          });
          continue;
        }
        throw error;
      }
      usedIn += reply.inputTokens;
      usedOut += reply.outputTokens;
      let replyText = visibleText(reply.text);
      const degenerate = isDegenerateText(replyText);
      modelCalls.push({
        stopReason: reply.stopReason ?? null,
        inputTokens: reply.inputTokens,
        outputTokens: reply.outputTokens,
        toolCalls: reply.toolCalls.length,
        ...(reply.reasoningCharacters != null ? { reasoningCharacters: reply.reasoningCharacters } : {}),
        ...(degenerate ? { degenerate: true } : {}),
      });

      if (degenerate) {
        if (reply.toolCalls.length) {
          // Keep the structured tool calls and discard the corrupted accompanying text.
          replyText = '';
        } else if (degenerateReplies++ === 0) {
          messages.push({
            role: 'user',
            text: 'Your previous response contained repetitive or corrupted text and was not shown to the athlete. Please write a short, coherent reply in the athlete’s language based on the conversation and tool results.',
          });
          continue;
        } else {
          outcome = 'invalid_response';
          text = interrupted('The coach could not finish this reply. Please try again.');
          break;
        }
      }

      if (reply.stopReason === 'max_tokens') {
        // A truncated response may contain an incomplete workout or plan. Do not store it.
        // Retrying with the same reasoning settings would repeat the long generation.
        retryWithoutReasoning = true;
        if (reply.toolCalls.length) {
          messages.push({ role: 'assistant', text: '', toolCalls: reply.toolCalls });
          for (const call of reply.toolCalls) {
            messages.push({
              role: 'tool',
              toolCallId: call.id,
              name: call.name,
              result: {
                error:
                  'Your response exceeded the output limit and was not applied. Send a more compact response, using sessions or repeat for repeated workouts.',
              },
            });
          }
        } else {
          messages.push({
            role: 'user',
            text: 'Your previous response exceeded the output limit and was not applied. Please send a shorter response.',
          });
        }
        continue;
      }

      // The model sometimes writes the completed plan as JSON text instead of calling the tool.
      if (
        !reply.toolCalls.length &&
        trainingGoal &&
        !proposedPlan &&
        tools.some((tool) => tool.name === 'write_plan')
      ) {
        const written = decode(replyText);
        const phases = Array.isArray(written) ? written : record(written).phases;
        if (
          Array.isArray(phases) &&
          phases.length > 0 &&
          phases.every((phase) => Array.isArray(decode(record(phase).workouts)))
        ) {
          reply = {
            ...reply,
            toolCalls: [{ id: `text-plan-${step}`, name: 'write_plan', input: { phases } }],
          };
          replyText = '';
        }
      }

      if (!reply.toolCalls.length) {
        if (replyText) {
          const planning = body.intent === 'plan' || body.intent === 'goal';
          const describesPlan =
            replyText.length > 500 &&
            /\b(phase|weeks?)\b/i.test(replyText) &&
            /\b(plan|goal|training|workouts?)\b/i.test(replyText);
          if (
            planning &&
            !proposedPlan &&
            !continuedPlanning &&
            step < CHAT_LIMITS.maxSteps - 1 &&
            (trainingGoal != null || describesPlan)
          ) {
            continuedPlanning = true;
            messages.push({ role: 'assistant', text: replyText });
            messages.push({
              role: 'user',
              text: trainingGoal
                ? 'Your message did not create a plan. If the athlete asked to create or revise a plan, call write_plan now with the phases. If you need essential information, call ask_question. Otherwise, give the athlete a concise answer.'
                : 'Your message did not create or change a plan. If the athlete asked to create or revise a plan, call revise_training_goal for a revision, or write_training_goal for a new goal, now to begin. If you were only answering a question, give the athlete a concise answer.',
            });
            continue;
          }
          const firstTurn = body.messages.filter((message) => message.role === 'user').length === 1;
          if (
            firstTurn &&
            !questionRetryText &&
            !proposedPlan &&
            !proposedWorkout &&
            !trainingGoal &&
            step < CHAT_LIMITS.maxSteps - 1 &&
            tools.some((tool) => tool.name === 'ask_question') &&
            /[?？]/.test(replyText) &&
            /\b(how (much|many|long|often)|what time|available time|time do you have)\b/i.test(replyText)
          ) {
            questionRetryText = replyText;
            messages.push({ role: 'assistant', text: replyText });
            messages.push({
              role: 'user',
              text: 'Show the athlete the same clarifying question using ask_question, with suggested answers.',
            });
            continue;
          }
          text = replyText;
          outcome = 'ok';
          break;
        }
        if (proposedPlan || proposedWorkout) {
          text = interrupted(text);
          outcome = 'ok';
          break;
        }
        messages.push({
          role: 'user',
          text: 'Your previous response was empty. Please reply to the athlete or use a tool.',
        });
        continue;
      }

      messages.push({ role: 'assistant', text: replyText, toolCalls: reply.toolCalls });
      for (const call of reply.toolCalls) {
        let result: unknown;
        try {
          if (!tools.some((tool) => tool.name === call.name)) {
            throw invalidTool(call.name);
          }
          const input = decode(call.input);
          if (call.name === 'ask_question') {
            const asked = parseChatQuestion(input);
            if (!asked) throw new AccountError(400, 'invalid_request', 'ask_question needs a non-empty prompt.');
            question = asked;
            result = { shown: true };
          } else if (
            call.name === 'write_training_goal' ||
            (call.name === 'revise_training_goal' && currentPlan)
          ) {
            trainingGoal =
              call.name === 'revise_training_goal' && currentPlan
                ? parseTrainingRevision(input, currentPlan)
                : parseTrainingGoal(input);
            result = {
              status: 'drafted',
              next: `Now call write_plan with the phases that follow this goal and training overview. Write one typical week of ${trainingGoal.daysPerWeek} workouts for each phase, and give each phase its starting week.${
                trainingGoal.availableMinutes != null
                  ? ` Each workout lasts ${trainingGoal.availableMinutes} minutes. Choose the warm-up, cool-down, and main set; the app gives the main set the time remaining between warm-up and cool-down.`
                  : ''
              }`,
            };
          } else if (call.name === 'write_plan') {
            const submitted = record(input);
            const combined = trainingGoal
              ? {
                  ...submitted,
                  ...(submitted.phases != null
                    ? { phases: resolvePhaseStarts(submitted.phases, trainingGoal.weeks) }
                    : {}),
                  goal: trainingGoal.goal,
                  trainingPlan: trainingGoal.trainingPlan,
                  daysPerWeek: trainingGoal.daysPerWeek,
                  availableMinutes: trainingGoal.availableMinutes,
                }
              : input;
            const planInput = record(combined);
            if (typeof planInput.trainingPlan !== 'string' || !planInput.trainingPlan.trim()) {
              throw new AccountError(
                400,
                'invalid_request',
                'trainingPlan is required. Write a one-line goal in goal and the longer training plan in trainingPlan.'
              );
            }
            const phases = decode(planInput.phases);
            const entries =
              Array.isArray(phases)
                ? phases.flatMap((phase) => {
                    const weekly = decode(record(phase).workouts);
                    return Array.isArray(weekly) ? weekly : [];
                  })
                : decode(planInput.workouts);
            if (trainingGoal && Array.isArray(phases)) {
              const days = trainingGoal.daysPerWeek;
              for (const [index, phase] of phases.entries()) {
                const weekly = decode(record(phase).workouts);
                if (!Array.isArray(weekly)) continue;
                const weeklyCount = weekly.reduce<number>((sum, item) => {
                  const sessions = record(item).sessions;
                  return sum + (sessions == null ? 1 : Number(sessions));
                }, 0);
                if (weeklyCount !== days) {
                  throw new AccountError(
                    400,
                    'invalid_request',
                    `phases[${index}] has ${weeklyCount} workouts in its typical week; the athlete trains ${days} days per week. Write one typical week for each phase.`
                  );
                }
              }
            }
            if (trainingGoal?.weeks != null && Array.isArray(entries)) {
              const sessionCount = (items: unknown[]) =>
                items.reduce<number>((sum, item) => {
                  const sessions = record(item).sessions;
                  return sum + (sessions == null ? 1 : Number(sessions));
                }, 0);
              const actual = Array.isArray(phases)
                ? phases.reduce<number>((sum, phase) => {
                    const weekly = decode(record(phase).workouts);
                    return sum + (Array.isArray(weekly) ? Number(record(phase).weeks ?? 1) * sessionCount(weekly) : 0);
                  }, 0)
                : sessionCount(entries) * Number(planInput.repeat ?? 1);
              const expected = trainingGoal.weeks * trainingGoal.daysPerWeek;
              if (actual !== expected) {
                throw new AccountError(
                  400,
                  'invalid_request',
                  `The training overview covers ${trainingGoal.weeks} weeks with ${trainingGoal.daysPerWeek} workouts per week, a total of ${expected} sessions. You submitted ${actual}. Send the complete plan with phases identified by startWeek, beginning at week 1, and one typical week of ${trainingGoal.daysPerWeek} workouts per phase.`
                );
              }
            }
            if (
              planInput.availableMinutes == null &&
              !(
                Array.isArray(entries) &&
                entries.length > 0 &&
                entries.every((entry) => record(entry).availableMinutes != null)
              )
            ) {
              throw new AccountError(
                400,
                'invalid_request',
                'availableMinutes is required. If the athlete has not said how much time they have for each workout, ask them with ask_question.'
              );
            }
            proposedPlan = await proposePlan(
              actingUser,
              combined,
              training.load.thresholdPaceSecondsPer500m ?? null,
              planTarget
            );
            result = planSummary(proposedPlan);
            const missing = trainingGoal
              ? missingOverviewPhases(
                  trainingGoal.trainingPlan,
                  record(submitted).phases,
                  trainingGoal.weeks
                )
              : [];
            const issues = trainingGoal ? workoutCoachingIssues(record(submitted).phases) : [];
            if (missing.length) {
              issues.unshift(
                `It continues one set of workouts through the later phases of your overview, which start in weeks ${missing.join(', ')}.`
              );
            }
            if (
              issues.length &&
              !reviewedPhases &&
              step < CHAT_LIMITS.maxSteps - 2 &&
              CHAT_LIMITS.timeoutMs - (Date.now() - started) >= 25_000
            ) {
              reviewedPhases = true;
              result = {
                status: 'needs_revision',
                message: `This preview is saved, but it needs revision. ${issues.join(' ')} Call write_plan again with the complete plan, writing workouts for every phase described in the overview through week ${trainingGoal!.weeks}.`,
              };
            }
          } else if (call.name === 'write_workouts') {
            const normalized = workoutInput(input);
            const converted = convertAiDraft(normalized.draft, {
              id: 'workoutcheck1',
              thresholdPaceSecondsPer500m: threshold,
            });
            if (!converted.ok) {
              throw new AccountError(400, 'invalid_request', conversionError(converted.errors, normalized.draft, threshold));
            }
            const rawAvailable = record(input).availableMinutes;
            const available =
              typeof rawAvailable === 'string' && rawAvailable.trim()
                ? Number(rawAvailable)
                : rawAvailable;
            if (
              typeof available !== 'number' ||
              !Number.isFinite(available) ||
              available <= 0 ||
              available > AI_WORKOUT_LIMITS.seconds / 60
            ) {
              throw new AccountError(
                400,
                'invalid_request',
                `availableMinutes is required and can be up to ${AI_WORKOUT_LIMITS.seconds / 60}. If the athlete has not said how much time they have, ask them with ask_question.`
              );
            }
            const fitted = fitWorkoutToTime(
              converted.draft,
              converted.workout,
              Math.max(1, Math.round(available * 60)),
              threshold
            );
            if (!fitted) {
              const total = minutes(converted.workout);
              throw new AccountError(
                400,
                'invalid_request',
                `The submitted workout lasts ${total == null ? 'an unknown number of' : total} minutes; the athlete has ${available} minutes. Redesign the main set for the workout's purpose so that warm-up, main work, recovery and cool-down together equal the available time. Use minutes for every step.`
              );
            }
            try {
              proposedWorkout = await proposeWorkout(actingUser, { draft: fitted.draft }, {
                athleteChosenDuration: true,
              });
            } catch (error) {
              if (!(error instanceof AccountError)) throw error;
              throw new AccountError(
                error.status,
                error.code,
                `${error.message} The submitted workout lasts ${minutes(converted.workout)} minutes.`
              );
            }
            result = {
              status: 'proposed',
              waitingFor: 'The athlete to tap Save.',
              name: proposedWorkout.name,
              totalMinutes: minutes(proposedWorkout.workout),
            };
          } else {
            // The coach filters individual private values below, keeping the remaining data.
            result = await callMcpTool(actingUser, call.name, record(input), false);
            if (call.name === 'read_workouts') result = compactWorkouts(result);
          }
          if (containsPrivateData(result)) {
            result = safeContext(result) ?? { error: 'The tool result included private data.' };
          }
        } catch (e) {
          console.log(
            JSON.stringify({
              event: 'ai_chat_tool_error',
              intent: body.intent,
              tool: call.name,
              errorName: e instanceof Error ? e.name : 'unknown',
              ...(e instanceof AccountError ? { code: e.code } : {}),
            })
          );
          result = { error: e instanceof AccountError ? e.message : 'The tool could not run.' };
        }
        messages.push({ role: 'tool', toolCallId: call.id, name: call.name, result });
      }
      // Once a proposal succeeds, earlier rejected attempts no longer need to influence the reply.
      for (const call of reply.toolCalls) {
        if (call.name !== 'write_plan' && call.name !== 'write_workouts') continue;
        const result = messages.find(
          (message) => message.role === 'tool' && message.toolCallId === call.id
        );
        if (result?.role === 'tool' && record(result.result).status === 'proposed') {
          removeFailedProposals(messages, call.name);
        } else if (result?.role === 'tool' && typeof record(result.result).error === 'string') {
          // Keep only the latest rejected draft so earlier mistakes do not accumulate.
          removeFailedProposals(messages, call.name, call.id);
        }
      }
      tools = trainingGoal ? trainingWorkoutTools(threshold != null) : initialTools;
      if (question) {
        text = replyText || question.prompt;
        outcome = 'ok';
        break;
      }
    }
    if (outcome !== 'ok' && outcome !== 'invalid_response') {
      // The model used every step without a final reply.
      outcome = proposedPlan || proposedWorkout ? 'ok' : 'incomplete';
      text = interrupted('The coach could not finish this reply. Please try again.');
    }
  } catch (error) {
    text = interrupted('AI is unavailable right now');
    outcome = 'unavailable';
    errorName = error instanceof Error ? error.name : 'unknown';
    errorMessage = error instanceof Error ? error.message.slice(0, 240) : 'unknown';
  } finally {
    const actual =
      outcome === 'unavailable' ? Math.max(reserved, costMicros(modelId, usedIn, usedOut)) : costMicros(modelId, usedIn, usedOut);
    await settleCall(userId, reserved, actual);
    credentials.delete(credential);
    logAi({
      feature: 'coaching_chat',
      model: modelId,
      inputTokens: usedIn,
      outputTokens: usedOut,
      costMicros: actual,
      durationMs: Date.now() - started,
      result: outcome,
      intent: body.intent,
      steps,
      modelCalls,
      ...(outcome === 'unavailable' ? { errorName, errorMessage } : {}),
    });
  }

  return { text, savedWorkoutIds, question, proposedPlan, proposedWorkout };
}

function removeFailedProposals(messages: ModelChatMessage[], name: string, keep?: string) {
  const failed = new Set(
    messages.flatMap((message) =>
      message.role === 'tool' &&
      message.name === name &&
      message.toolCallId !== keep &&
      typeof record(message.result).error === 'string'
        ? [message.toolCallId]
        : []
    )
  );
  if (!failed.size) return;
  const kept: ModelChatMessage[] = [];
  for (const message of messages) {
    if (message.role === 'tool' && failed.has(message.toolCallId)) continue;
    if (message.role === 'assistant' && message.toolCalls?.some((call) => failed.has(call.id))) {
      const toolCalls = message.toolCalls.filter((call) => !failed.has(call.id));
      if (toolCalls.length) kept.push({ ...message, toolCalls });
      continue;
    }
    kept.push(message);
  }
  messages.splice(0, messages.length, ...kept);
}

function invalidTool(name: string): AccountError {
  return new AccountError(400, 'invalid_request', `The tool ${name} is not available in this chat.`);
}
