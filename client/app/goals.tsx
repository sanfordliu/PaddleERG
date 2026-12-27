import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Switch, Text, TextInput, useTheme } from 'react-native-paper';
import { AccountRequestError, accountApi } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import {
  displayGoalValue,
  EMPTY_GOALS,
  GOAL_LABELS,
  goalsReadyToConfirm,
  normalizeGoals,
  type GoalDraft,
  type GoalsReply,
  type GoalsState,
} from '@/src/account/goals';
import { Notice } from '@/src/components/Notice';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { currentUserId, useAuthStore } from '@/src/store/authStore';
import { space } from '@/src/theme';

const CONSENT =
  'A goals conversation sends your goal in your own words, the answers so far, known sport and experience, an age range, and how many PaddleERG workouts you have saved. It goes to Amazon Bedrock, starting in US East (N. Virginia). Processing may also run in Ohio or Oregon. Names, email, account IDs, Strava IDs, device names and second-by-second readings are not sent. Nothing is used until you confirm the summary.';

export default function GoalsScreen() {
  const theme = useTheme();
  useAuthStore((s) => s.sessionUser);
  useAuthStore((s) => s.tokens);
  const userId = currentUserId();
  const live = useAccountStore((s) => s.live);
  const [state, setState] = useState<GoalsState | null>(null);
  const [draft, setDraft] = useState<GoalDraft>(EMPTY_GOALS);
  const [editing, setEditing] = useState(false);
  const [statement, setStatement] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  const load = async () => {
    if (!userId || !live) return;
    try {
      const next = await accountApi.getGoals(userId);
      setState(next);
      if (next.confirmed) setDraft({ ...EMPTY_GOALS, ...next.confirmed });
      else if (next.conversation?.draft) setDraft({ ...EMPTY_GOALS, ...next.conversation.draft });
    } catch (e) {
      setNotice(e instanceof AccountRequestError ? e.message : 'Could not load goals.');
    }
  };

  useEffect(() => {
    let liveLoad = true;
    void (async () => {
      if (!userId || !live) return;
      try {
        const next = await accountApi.getGoals(userId);
        if (!liveLoad) return;
        setState(next);
        if (next.confirmed) setDraft({ ...EMPTY_GOALS, ...next.confirmed });
        else if (next.conversation?.draft) setDraft({ ...EMPTY_GOALS, ...next.conversation.draft });
      } catch (e) {
        if (liveLoad) {
          setNotice(e instanceof AccountRequestError ? e.message : 'Could not load goals.');
        }
      }
    })();
    return () => {
      liveLoad = false;
    };
  }, [live, userId]);

  const muted = { color: theme.colors.onSurfaceVariant };
  const conversation = state?.conversation ?? null;
  const reply: GoalsReply | null = conversation?.lastReply ?? null;
  const asking = Boolean(reply?.nextQuestion);
  const summaryReady = Boolean(conversation && !asking && (reply?.goals.goal || conversation.draft.goal));
  const aiReady = Boolean(state?.ai.available && state.ai.consent);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setNotice(null);
    try {
      await work();
    } catch (e) {
      setNotice(e instanceof AccountRequestError ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const toggleConsent = (enabled: boolean) =>
    run(async () => {
      if (!userId) return;
      await accountApi.putAiConsent(userId, enabled);
      await load();
    });

  const startConversation = () =>
    run(async () => {
      if (!userId) return;
      const result = await accountApi.goalsTurn(userId, { statement: statement.trim() });
      setNotice(result.notice);
      await load();
    });

  const sendAnswer = (text: string) =>
    run(async () => {
      if (!userId) return;
      const result = await accountApi.goalsTurn(userId, { answer: text.trim() });
      setAnswer('');
      setNotice(result.notice);
      await load();
    });

  const confirm = () =>
    run(async () => {
      if (!userId) return;
      const goals = normalizeGoals(draft);
      if (!goalsReadyToConfirm(goals)) return;
      const saved = await accountApi.putGoals(userId, { goals, version: state?.version ?? null });
      setDraft({ ...EMPTY_GOALS, ...saved.confirmed });
      setEditing(false);
      await load();
    });

  return (
    <ScreenPanel title="Goals" onClose={close} closeAccessibilityLabel="Close goals">
      <View style={styles.column}>
        <Text variant="bodyLarge" style={muted}>
          State a goal in your own words. AI can ask a few questions, then you edit and confirm a
          summary. Nothing is used until you confirm. Goals can be changed later.
        </Text>

        {!live ? (
          <Notice message="Account storage is not set up, so goals cannot be saved yet." />
        ) : !userId ? (
          <Notice message="Sign in to save goals with your account and activity history." />
        ) : null}

        {notice ? <Notice message={notice} /> : null}

        {state?.confirmed && !editing ? (
          <View style={[styles.card, { borderColor: theme.colors.outlineVariant }]}>
            <Text variant="titleMedium">Confirmed goals</Text>
            {GOAL_LABELS.map(({ key, label }) => (
              <Text key={key} variant="bodyMedium" style={muted}>
                {label}: {displayGoalValue(state.confirmed![key])}
              </Text>
            ))}
            <Button mode="contained-tonal" onPress={() => setEditing(true)} disabled={busy}>
              Change goals
            </Button>
          </View>
        ) : null}

        {userId && live && !state?.ai.available ? (
          <Notice message="AI is switched off. You can still write, edit and confirm goals yourself." />
        ) : null}

        {userId && live && state?.ai.available ? (
          <View style={styles.block}>
            <Text variant="bodyMedium" style={muted}>
              {CONSENT}
            </Text>
            <View style={styles.row}>
              <Text variant="bodyLarge">Use AI for goals and band explanations</Text>
              <Switch
                value={state.ai.consent}
                onValueChange={(value) => void toggleConsent(value)}
                disabled={busy}
              />
            </View>
          </View>
        ) : null}

        {userId && live && aiReady && !summaryReady ? (
          <View style={styles.block}>
            {!conversation ? (
              <>
                <TextInput
                  mode="outlined"
                  label="Your goal"
                  value={statement}
                  onChangeText={setStatement}
                  multiline
                />
                <Button
                  mode="contained"
                  onPress={() => void startConversation()}
                  disabled={busy || !statement.trim()}>
                  Start conversation
                </Button>
              </>
            ) : (
              <>
                <Text variant="bodyLarge">{reply?.message ?? 'Continue from your answers so far.'}</Text>
                {asking ? (
                  <>
                    <Text variant="titleSmall">{reply?.nextQuestion?.text}</Text>
                    <View style={styles.quick}>
                      {(reply?.nextQuestion?.quickAnswers ?? []).map((choice) => (
                        <Button key={choice} mode="outlined" onPress={() => void sendAnswer(choice)} disabled={busy}>
                          {choice}
                        </Button>
                      ))}
                    </View>
                    <TextInput
                      mode="outlined"
                      label="Your answer"
                      value={answer}
                      onChangeText={setAnswer}
                    />
                    <Button
                      mode="contained"
                      onPress={() => void sendAnswer(answer)}
                      disabled={busy || !answer.trim()}>
                      Send answer
                    </Button>
                  </>
                ) : null}
              </>
            )}
          </View>
        ) : null}

        {userId && live && (editing || summaryReady || (!state?.confirmed && !aiReady)) ? (
          <View style={[styles.card, { borderColor: theme.colors.outlineVariant }]}>
            <Text variant="titleMedium">Summary</Text>
            <Text variant="bodyMedium" style={muted}>
              Edit anything here, then confirm. Unconfirmed answers are not used.
            </Text>
            {GOAL_LABELS.map(({ key, label }) => (
              <TextInput
                key={key}
                mode="outlined"
                label={label}
                value={draft[key] == null ? '' : String(draft[key])}
                onChangeText={(value) =>
                  setDraft((current) => ({
                    ...current,
                    [key]:
                      key === 'daysPerWeek' || key === 'minutesPerSession'
                        ? value.trim()
                          ? Number(value)
                          : null
                        : value.trim()
                          ? value
                          : null,
                  }))
                }
              />
            ))}
            <Button mode="contained" onPress={() => void confirm()} disabled={busy || !goalsReadyToConfirm(draft)}>
              Confirm goals
            </Button>
          </View>
        ) : null}
      </View>
    </ScreenPanel>
  );
}

const styles = StyleSheet.create({
  column: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    gap: space.md,
    paddingHorizontal: space.sm,
    paddingBottom: space.xl,
  },
  card: { borderWidth: 1, borderRadius: 12, padding: space.md, gap: space.sm },
  block: { gap: space.md },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.md },
  quick: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});
