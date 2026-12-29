import { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
  useLocalRuntime,
  type ChatModelAdapter,
} from '@assistant-ui/react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import { AccountRequestError, accountApi } from '@/src/account/api';
import { refreshLibraryFromAccount } from '@/src/account/libraryAccount';
import { oneLineGoal, type PlanState } from '@/src/account/plan';
import type { ProposedWorkout } from '@/src/account/proposedWorkout';
import { assistantReplyText } from '@/src/components/coach/replyText';
import { BaselinePlanChoices } from '@/src/components/coach/BaselinePanel';
import { WaitingDots } from '@/src/components/coach/WaitingDots';
import { assistantReplyWaiting } from '@/src/components/coach/waiting';
import { formatPace } from '@/src/metrics/catalog';
import { currentUserId } from '@/src/store/authStore';
import { space } from '@/src/theme';
import { coachedWorkoutDescription, totalsLabel, workoutDescription } from '@/src/workouts/core/labels';

export interface ChatQuestion {
  prompt: string;
  choices: string[];
  allowFreeform: boolean;
}

export type ChatIntent = 'goal' | 'workout' | 'plan';

const STARTERS = {
  goal: [
    'Finish a 5 km paddle this summer',
    'Paddle three times a week for 30 minutes',
    'Build endurance for a long coastal paddle',
  ],
  plan: [
    'Finish a 5 km paddle this summer',
    'Paddle three times a week for 30 minutes',
    'Build endurance for a long coastal paddle',
  ],
  workout: [
    'An easy 20 minute paddle',
    'Intervals: five rounds of two minutes',
    'A steady 30 minute session',
  ],
} as const;

const OPENING = {
  goal: 'Tell me what you want to achieve. I’ll ask how much time you have for each workout, then write a one-line goal and a training plan.',
  plan: 'Tell me what you want to achieve. I’ll ask how much time you have for each workout, then write a one-line goal and a training plan.',
  newPlan:
    'Tell me what you want to achieve. I’ll ask how much time you have for each workout, then write a one-line goal and a training plan. Your other saved plans stay as they are.',
  editPlan: 'Tell me what to change in this plan. I’ll keep the other saved plans as they are.',
  workout: 'Tell me what kind of session you want and how much time you have. I can build a workout. You can save it or ask for a change.',
} as const;

function textOf(message: { content?: readonly { type?: string; text?: string }[] }): string {
  return (message.content ?? [])
    .filter((part) => part.type === 'text' && part.text)
    .map((part) => part.text)
    .join('\n');
}

export function CoachChat({
  intent,
  planMode,
  planId,
}: {
  intent: ChatIntent;
  planMode?: 'new' | 'edit';
  planId?: string;
}) {
  const [question, setQuestion] = useState<ChatQuestion | null>(null);
  const [proposedPlan, setProposedPlan] = useState<PlanState | null>(null);
  const [proposedWorkout, setProposedWorkout] = useState<ProposedWorkout | null>(null);
  const [workoutSaved, setWorkoutSaved] = useState(false);
  // Keep the current proposal available for review while the athlete discusses it.
  const pendingPlan = useRef<PlanState | null>(null);
  const pendingWorkout = useRef<ProposedWorkout | null>(null);
  const adapter = useMemo<ChatModelAdapter>(
    () => ({
      async *run({ messages }) {
        const userId = currentUserId();
        if (!userId) {
          yield { content: [{ type: 'text', text: 'Sign in to continue.' }] };
          return;
        }
        const history = messages
          .map((message) => ({
            role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
            text: textOf(message).slice(0, 4000),
          }))
          .filter((message) => message.text.trim())
          .slice(-40);
        if (!history.length || history[history.length - 1]?.role !== 'user') {
          yield { content: [{ type: 'text', text: 'Send a message to continue.' }] };
          return;
        }
        setQuestion(null);
        setProposedPlan(null);
        setProposedWorkout(null);
        setWorkoutSaved(false);
        try {
          const reply = await accountApi.chat(userId, {
            intent,
            messages: history,
            ...(planMode ? { planMode } : {}),
            ...(planId ? { planId } : {}),
          });
          // The coach can save a new goal during the conversation.
          void accountApi.getGoals(userId).catch(() => undefined);
          if (reply.savedWorkoutIds?.length) {
            try {
              await refreshLibraryFromAccount();
            } catch {
              // The workout is on the account. The next sync still loads it.
            }
          }
          pendingPlan.current = reply.proposedPlan ?? pendingPlan.current;
          pendingWorkout.current = reply.proposedWorkout ?? pendingWorkout.current;
          setQuestion(reply.question ?? null);
          setProposedPlan(pendingPlan.current);
          setProposedWorkout(pendingWorkout.current);
          const spoken = assistantReplyText(reply);
          yield { content: [{ type: 'text', text: spoken }] };
        } catch (e) {
          void accountApi.getGoals(userId).catch(() => undefined);
          setProposedPlan(pendingPlan.current);
          setProposedWorkout(pendingWorkout.current);
          const text = e instanceof AccountRequestError ? e.message : 'Could not reach the coach.';
          yield { content: [{ type: 'text', text }] };
        }
      },
    }),
    [intent, planMode, planId]
  );
  const opening =
    planMode === 'new' ? OPENING.newPlan : planMode === 'edit' ? OPENING.editPlan : OPENING[intent];
  const runtime = useLocalRuntime(adapter, {
    initialMessages: [
      {
        role: 'assistant',
        content: [{ type: 'text', text: opening }],
      },
    ],
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <CoachThread
        intent={intent}
        planMode={planMode}
        planId={planId}
        question={question}
        proposedPlan={proposedPlan}
        onProposedPlanChange={(plan) => {
          pendingPlan.current = plan;
          setProposedPlan(plan);
        }}
        proposedWorkout={proposedWorkout}
        workoutSaved={workoutSaved}
        onWorkoutSaved={() => {
          pendingWorkout.current = null;
          setProposedWorkout(null);
          setWorkoutSaved(true);
        }}
      />
    </AssistantRuntimeProvider>
  );
}

function CoachThread({
  intent,
  planMode,
  planId,
  question,
  proposedPlan,
  onProposedPlanChange,
  proposedWorkout,
  workoutSaved,
  onWorkoutSaved,
}: {
  intent: ChatIntent;
  planMode?: 'new' | 'edit';
  planId?: string;
  question: ChatQuestion | null;
  proposedPlan: PlanState | null;
  onProposedPlanChange: (plan: PlanState) => void;
  proposedWorkout: ProposedWorkout | null;
  workoutSaved: boolean;
  onWorkoutSaved: () => void;
}) {
  const theme = useTheme();
  const aui = useAui();
  const messages = useAuiState((s) => s.thread.messages);
  const started = messages.some((message) => message.role === 'user');
  const running = useAuiState((s) => s.thread.isRunning);
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const [savingWorkout, setSavingWorkout] = useState(false);
  const [saveWorkoutError, setSaveWorkoutError] = useState<string | null>(null);
  const [acceptedPlan, setAcceptedPlan] = useState<PlanState | null>(null);
  const keyboardInset = useWebKeyboardInset();

  useEffect(() => {
    if (intent === 'workout' || planMode === 'new') return;
    const userId = currentUserId();
    if (!userId) return;
    let active = true;
    const load =
      planMode === 'edit' && planId
        ? accountApi.getSavedPlan(userId, planId)
        : accountApi.getPlan(userId);
    void load
      .then((reply) => {
        if (active) setAcceptedPlan(reply.plan?.accepted ? reply.plan : null);
      })
      .catch(() => {
        if (active) setAcceptedPlan(null);
      });
    return () => {
      active = false;
    };
  }, [intent, planMode, planId]);

  const fill = (text: string) => {
    aui.composer.setText(text);
  };
  const answer = (text: string) => {
    aui.composer.setText(text);
    aui.composer.send();
  };
  const accept = async () => {
    const userId = currentUserId();
    if (!userId) return;
    setAccepting(true);
    setAcceptError(null);
    try {
      await accountApi.acceptPlan(userId);
      if (planMode === 'edit') {
        if (router.canGoBack()) router.back();
        else router.replace('/settings?tab=plans');
        return;
      }
      if (router.canDismiss()) router.dismissTo('/');
      else router.replace('/');
    } catch (e) {
      setAcceptError(e instanceof AccountRequestError ? e.message : 'Could not accept the plan.');
    } finally {
      setAccepting(false);
    }
  };
  const saveWorkout = async () => {
    const userId = currentUserId();
    if (!userId) return;
    setSavingWorkout(true);
    setSaveWorkoutError(null);
    try {
      await accountApi.saveProposedWorkout(userId);
      try {
        await refreshLibraryFromAccount();
      } catch {
        // The workout is on the account. The next sync still loads it.
      }
      onWorkoutSaved();
    } catch (e) {
      setSaveWorkoutError(e instanceof AccountRequestError ? e.message : 'Could not save the workout.');
    } finally {
      setSavingWorkout(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={[
        styles.thread,
        {
          backgroundColor: theme.colors.background,
          paddingBottom: keyboardInset,
        },
      ]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ThreadPrimitive.Root style={[styles.thread, { backgroundColor: theme.colors.background }]}>
        <ThreadPrimitive.MessagesFlatList
          autoScroll
          keyboardShouldPersistTaps="handled"
          style={styles.list}
          contentContainerStyle={styles.listContent}
          ListFooterComponent={
            <View style={styles.threadFooter}>
              {!started ? (
                <View style={styles.starters}>
                  <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
                    Try one of these
                  </Text>
                  {STARTERS[intent].map((prompt) => (
                    <Pressable
                      key={prompt}
                      onPress={() => fill(prompt)}
                      accessibilityRole="button"
                      accessibilityLabel={prompt}
                      style={[
                        styles.starter,
                        { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
                      ]}>
                      <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                        {prompt}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
              {question && !running ? (
                <View
                  style={[
                    styles.question,
                    { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
                  ]}>
                  <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
                    {question.prompt}
                  </Text>
                  {question.choices.map((choice) => (
                    <Button
                      key={choice}
                      mode="contained-tonal"
                      onPress={() => answer(choice)}
                      style={styles.choice}>
                      {choice}
                    </Button>
                  ))}
                  {question.allowFreeform ? (
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      Or type your own answer below.
                    </Text>
                  ) : null}
                </View>
              ) : null}
              {acceptedPlan && !proposedPlan && !running ? (
                <View
                  style={[
                    styles.question,
                    { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
                  ]}>
                  <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
                    Current plan
                  </Text>
                  <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                    {oneLineGoal(acceptedPlan.goal)}
                  </Text>
                  {acceptedPlan.trainingPlan ? (
                    <>
                      <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
                        Training plan
                      </Text>
                      <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                        {acceptedPlan.trainingPlan}
                      </Text>
                    </>
                  ) : null}
                </View>
              ) : null}
              {proposedPlan && !running ? (
                <View
                  style={[
                    styles.question,
                    { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
                  ]}>
                  <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
                    Proposed plan
                  </Text>
                  <View style={styles.planContent}>
                    {proposedPlan.trainingPlan ? (
                      <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
                        Goal
                      </Text>
                    ) : null}
                    <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                      {proposedPlan.goal}
                    </Text>
                    {proposedPlan.trainingPlan ? (
                      <>
                        <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
                          Training plan
                        </Text>
                        <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                          {proposedPlan.trainingPlan}
                        </Text>
                        <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
                          Workouts
                        </Text>
                      </>
                    ) : null}
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {[
                        proposedPlan.weeks ? `${proposedPlan.weeks} weeks` : 'No set date',
                        proposedPlan.daysPerWeek ? `${proposedPlan.daysPerWeek} times a week` : null,
                        `${proposedPlan.sessionCount} sessions`,
                        proposedPlan.thresholdPaceSecondsPer500m &&
                        proposedPlan.baseline?.protocol !== 'beginner'
                          ? `Threshold ${formatPace(proposedPlan.thresholdPaceSecondsPer500m)} /500m`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                    <BaselinePlanChoices
                      plan={proposedPlan}
                      proposed
                      disabled={accepting}
                      onChange={onProposedPlanChange}
                    />
                    {proposedPlan.sport && !proposedPlan.baseline ? (
                      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                        {proposedPlan.skippedBaseline
                          ? 'Workouts use perceived effort.'
                          : 'Targets will be set after your baseline test.'}
                      </Text>
                    ) : null}
                    {proposedPlan.sessions.map((session, index) => (
                      <View key={session.id} style={styles.planItem}>
                        <Text variant="titleSmall">
                          {index + 1}. {session.name}
                        </Text>
                        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                          {coachedWorkoutDescription(session.workout, session.draft)} · {totalsLabel(session.workout)}
                        </Text>
                        {session.draft?.why ? (
                          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                            {session.draft.why}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                    {proposedPlan.milestones?.length ? (
                      <View style={styles.planItem}>
                        <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
                          Milestones
                        </Text>
                        {proposedPlan.milestones.map((milestone) => (
                          <View key={milestone.session} style={styles.planItem}>
                            <Text variant="labelLarge" style={{ color: theme.colors.onSurface }}>
                              {milestone.title}
                            </Text>
                            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                              {milestone.detail}
                            </Text>
                          </View>
                        ))}
                      </View>
                    ) : null}
                  </View>
                  {acceptError ? (
                    <Text variant="bodySmall" style={{ color: theme.colors.error }}>
                      {acceptError}
                    </Text>
                  ) : null}
                  <Button mode="contained" onPress={() => void accept()} disabled={accepting}>
                    Accept plan
                  </Button>
                  <Button mode="contained-tonal" onPress={() => fill('Please change the plan.')}>
                    Ask for a change
                  </Button>
                </View>
              ) : null}
              {proposedWorkout && !running ? (
                <View
                  style={[
                    styles.question,
                    { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
                  ]}>
                  <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
                    Proposed workout
                  </Text>
                  <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                    {proposedWorkout.name}
                  </Text>
                  <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    {workoutDescription(proposedWorkout.workout)} · {totalsLabel(proposedWorkout.workout)}
                  </Text>
                  {proposedWorkout.why ? (
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {proposedWorkout.why}
                    </Text>
                  ) : null}
                  {saveWorkoutError ? (
                    <Text variant="bodySmall" style={{ color: theme.colors.error }}>
                      {saveWorkoutError}
                    </Text>
                  ) : null}
                  <Button mode="contained" onPress={() => void saveWorkout()} disabled={savingWorkout}>
                    Save
                  </Button>
                  <Button mode="contained-tonal" onPress={() => fill('Please change the workout.')}>
                    Change
                  </Button>
                </View>
              ) : null}
              {workoutSaved && !proposedWorkout && !running ? (
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, paddingBottom: space.md }}>
                  Saved to your library.
                </Text>
              ) : null}
            </View>
          }>
          {({ message }) => {
            const mine = message.role === 'user';
            const waiting = assistantReplyWaiting(message);
            return (
              <MessagePrimitive.Root
                style={[
                  styles.bubble,
                  {
                    alignSelf: mine ? 'flex-end' : 'flex-start',
                    backgroundColor: mine ? theme.colors.primaryContainer : theme.colors.surface,
                    borderColor: theme.colors.outlineVariant,
                  },
                ]}>
                {waiting ? (
                  <WaitingDots color={theme.colors.onSurfaceVariant} />
                ) : (
                  <MessagePrimitive.Parts>
                    {({ part }) =>
                      part.type === 'text' ? (
                        <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
                          {part.text}
                        </Text>
                      ) : null
                    }
                  </MessagePrimitive.Parts>
                )}
              </MessagePrimitive.Root>
            );
          }}
        </ThreadPrimitive.MessagesFlatList>
        <ComposerPrimitive.Root
          style={[
            styles.composer,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
          ]}>
          <ComposerPrimitive.Input
            placeholder="Message"
            placeholderTextColor={theme.colors.onSurfaceVariant}
            multiline
            style={[styles.input, { color: theme.colors.onSurface }]}
          />
          <ComposerPrimitive.Send
            style={[styles.send, { backgroundColor: theme.colors.primary }]}
            accessibilityLabel="Send">
            <Text variant="labelLarge" style={{ color: theme.colors.onPrimary }}>
              Send
            </Text>
          </ComposerPrimitive.Send>
        </ComposerPrimitive.Root>
      </ThreadPrimitive.Root>
    </KeyboardAvoidingView>
  );
}

/** Keep the composer above the iOS Safari keyboard when the visual viewport shrinks. */
function useWebKeyboardInset(): number {
  const [inset, setInset] = useState(0);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const viewport = window.visualViewport;
    if (!viewport) return;

    const update = () => {
      const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      setInset(covered);
    };

    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  return inset;
}

const styles = StyleSheet.create({
  thread: { flex: 1, minHeight: 0 },
  list: { flex: 1 },
  listContent: { gap: space.sm, paddingHorizontal: space.xs, paddingBottom: space.md },
  bubble: {
    maxWidth: '88%',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  threadFooter: { gap: space.sm },
  starters: { gap: space.sm, paddingBottom: space.md },
  starter: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  question: {
    gap: space.sm,
    borderWidth: 1,
    borderRadius: 12,
    padding: space.md,
    marginBottom: space.md,
  },
  choice: { alignSelf: 'stretch' },
  planItem: { gap: 2 },
  planContent: { gap: space.sm },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space.sm,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    marginTop: space.sm,
  },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 120,
    paddingHorizontal: space.sm,
    paddingTop: 11,
    paddingBottom: 11,
    fontSize: 16,
    lineHeight: 22,
    textAlignVertical: 'center',
  },
  send: {
    minHeight: 44,
    paddingHorizontal: space.lg,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
