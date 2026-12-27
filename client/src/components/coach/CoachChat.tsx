import { useMemo } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet } from 'react-native';
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useLocalRuntime,
  type ChatModelAdapter,
} from '@assistant-ui/react-native';
import { Text, useTheme } from 'react-native-paper';
import { AccountRequestError, accountApi } from '@/src/account/api';
import { refreshLibraryFromAccount } from '@/src/account/libraryAccount';
import { currentUserId } from '@/src/store/authStore';
import { space } from '@/src/theme';

function textOf(message: { content?: readonly { type?: string; text?: string }[] }): string {
  return (message.content ?? [])
    .filter((part) => part.type === 'text' && part.text)
    .map((part) => part.text)
    .join('\n');
}

export function CoachChat({ intent }: { intent: 'goal' | 'workout' }) {
  const theme = useTheme();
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
        try {
          const reply = await accountApi.chat(userId, { intent, messages: history });
          if (reply.savedWorkoutIds?.length) {
            try {
              await refreshLibraryFromAccount();
            } catch {
              // The workout is on the account. The next sync still loads it.
            }
          }
          yield { content: [{ type: 'text', text: reply.text || 'Done.' }] };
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
          <ComposerPrimitive.Root style={[styles.composer, { borderColor: theme.colors.outlineVariant }]}>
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
    </AssistantRuntimeProvider>
  );
}

const styles = StyleSheet.create({
  thread: { flex: 1, minHeight: 0 },
  list: { flex: 1 },
  listContent: { gap: space.sm, paddingBottom: space.md },
  bubble: {
    maxWidth: '88%',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: space.sm,
  },
  input: { flex: 1, minHeight: 44, maxHeight: 120, paddingVertical: space.sm },
  send: {
    minHeight: 44,
    paddingHorizontal: space.lg,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
