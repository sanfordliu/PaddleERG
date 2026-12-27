import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, View } from 'react-native';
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
import { currentUserId } from '@/src/store/authStore';
import { space } from '@/src/theme';

export interface ChatQuestion {
  prompt: string;
  choices: string[];
  allowFreeform: boolean;
}

const STARTERS = {
  goal: [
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

function textOf(message: { content?: readonly { type?: string; text?: string }[] }): string {
  return (message.content ?? [])
    .filter((part) => part.type === 'text' && part.text)
    .map((part) => part.text)
    .join('\n');
}

export function CoachChat({ intent }: { intent: 'goal' | 'workout' }) {
  const [question, setQuestion] = useState<ChatQuestion | null>(null);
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
        try {
          const reply = await accountApi.chat(userId, { intent, messages: history });
          if (reply.savedWorkoutIds?.length) {
            try {
              await refreshLibraryFromAccount();
            } catch {
              // The workout is on the account. The next sync still loads it.
            }
          }
          setQuestion(reply.question ?? null);
          const spoken =
            reply.question && (!reply.text.trim() || reply.text.trim() === reply.question.prompt)
              ? 'Choose the answer that fits?'
              : reply.text || 'Done.';
          yield { content: [{ type: 'text', text: spoken }] };
        } catch (e) {
          const text = e instanceof AccountRequestError ? e.message : 'Could not reach the coach.';
          yield { content: [{ type: 'text', text }] };
        }
      },
    }),
    [intent]
  );
  const runtime = useLocalRuntime(adapter, {
    initialMessages: [
      {
        role: 'assistant',
        content: [
          {
            type: 'text',
            text:
              intent === 'goal'
                ? 'Tell me the goal in your own words. I can help write it and save it.'
                : 'Tell me what kind of session you want. I can build a workout and save it to your library.',
          },
        ],
      },
    ],
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <CoachThread intent={intent} question={question} />
    </AssistantRuntimeProvider>
  );
}

function CoachThread({
  intent,
  question,
}: {
  intent: 'goal' | 'workout';
  question: ChatQuestion | null;
}) {
  const theme = useTheme();
  const aui = useAui();
  const messages = useAuiState((s) => s.thread.messages);
  const started = messages.some((message) => message.role === 'user');
  const running = useAuiState((s) => s.thread.isRunning);

  const fill = (text: string) => {
    aui.composer.setText(text);
  };
  const answer = (text: string) => {
    aui.composer.setText(text);
    aui.composer.send();
  };

  return (
    <KeyboardAvoidingView
      style={styles.thread}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ThreadPrimitive.Root style={styles.thread}>
        <ThreadPrimitive.MessagesFlatList
          autoScroll
          style={styles.list}
          contentContainerStyle={styles.listContent}>
          {({ message }) => {
            const mine = message.role === 'user';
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
                <MessagePrimitive.Parts>
                  {({ part }) =>
                    part.type === 'text' ? (
                      <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
                        {part.text}
                      </Text>
                    ) : null
                  }
                </MessagePrimitive.Parts>
              </MessagePrimitive.Root>
            );
          }}
        </ThreadPrimitive.MessagesFlatList>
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
    // Equal inset around a 22px line keeps the placeholder centered in the 44px field.
    paddingTop: 11,
    paddingBottom: 11,
    // react-native-web defaults TextInput to 14px, and iOS Safari zooms focused fields under 16px.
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
