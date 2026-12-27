import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Switch, Text, useTheme } from 'react-native-paper';
import {
  LOAD_LIMIT_NOTICE,
  MEDICAL_HELP_MESSAGE,
  TODAY_PICK_TIMEOUT_MS,
  chooseTodayWorkouts,
  declaredTodayIntensity,
  todayShortlist,
  type Feeling,
  type OtherTraining,
  type RankedTodayWorkout,
} from '@paddleerg/shared';
import { AccountRequestError, accountApi } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { useHistoryStore } from '@/src/account/historyStore';
import { Notice } from '@/src/components/Notice';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { StartBlocked } from '@/src/components/workouts/StartBlocked';
import { resolveMaxHr } from '@/src/metrics/bandDefaults';
import { currentUserId, useAuthStore } from '@/src/store/authStore';
import { useAthleteStore } from '@/src/store/athleteStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import { useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import { space } from '@/src/theme';
import {
  bestPacesFromAccount,
  declaredIntensityForSave,
  loadHistoryFromAccount,
  usualStrokeRateFromAccount,
} from '@/src/workouts/loadCheck';
import { totalsLabel, workoutDescription } from '@/src/workouts/core/labels';
import { useStartWorkout } from '@/src/workouts/useStartWorkout';

const CONSENT =
  'Choosing today’s workout can send how you feel, other training, your goal in your own words, finished pace and heart rate bands, an age range, recent PaddleERG training summaries, and the structure of up to five workouts. Workout names are not sent. It goes to Amazon Bedrock, starting in US East (N. Virginia). Processing may also run in Ohio or Oregon. Names, email, account IDs, Strava IDs, device names and second-by-second readings are not sent.';

const FEELINGS: { value: Feeling; label: string }[] = [
  { value: 'good', label: 'Good' },
  { value: 'tired', label: 'Tired' },
  { value: 'sore', label: 'Sore' },
  { value: 'ill', label: 'Ill' },
  { value: 'pain', label: 'In pain' },
  { value: 'chest-pain', label: 'Chest pain' },
  { value: 'fainting', label: 'Fainting' },
  { value: 'breathless', label: 'Unusual breathlessness' },
];

const OTHER: { value: OtherTraining; label: string }[] = [
  { value: 'none', label: 'No' },
  { value: 'easy', label: 'Yes, easy' },
  { value: 'hard', label: 'Yes, hard' },
];

type Step = 'questions' | 'choosing' | 'choice' | 'rest';

export default function TodayWorkoutScreen() {
  const theme = useTheme();
  useAuthStore((s) => s.sessionUser);
  useAuthStore((s) => s.tokens);
  const userId = currentUserId();
  const live = useAccountStore((s) => s.live);
  const sport = useStravaStore((s) => s.sportType);
  const threshold = useTrainingStore((s) => s.bands[sport]?.value ?? null);
  const saved = useWorkoutLibraryStore((s) => s.workouts);
  const aiById = useWorkoutLibraryStore((s) => s.aiById);
  const history = useHistoryStore((s) => s.workouts);
  const loadHistory = useHistoryStore((s) => s.load);
  const loadMore = useHistoryStore((s) => s.loadMore);
  const historyCursor = useHistoryStore((s) => s.cursor);
  const profile = useAthleteStore((s) => s.profile);
  const hrZones = useAthleteStore((s) => s.hrZones);
  const measured = useTrainingStore((s) => s.bands.maxHr ?? null);
  const { blocked, start } = useStartWorkout();

  const [feeling, setFeeling] = useState<Feeling>('good');
  const [otherTraining, setOtherTraining] = useState<OtherTraining>('none');
  const [step, setStep] = useState<Step>('questions');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [aiAvailable, setAiAvailable] = useState(false);
  const [consent, setConsent] = useState(false);
  const [goals, setGoals] = useState<{
    goal: string | null;
    minutesPerSession: number | null;
    daysPerWeek: number | null;
    likedWorkouts: string | null;
    dislikedWorkouts: string | null;
  } | null>(null);
  const [ranked, setRanked] = useState<RankedTodayWorkout[]>([]);
  const [index, setIndex] = useState(0);
  const [reason, setReason] = useState<string | null>(null);
  const [restMessage, setRestMessage] = useState<string | null>(null);
  const [medicalHelp, setMedicalHelp] = useState(false);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/workouts');
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      if (!userId || !live) return;
      try {
        const [status, goalState] = await Promise.all([accountApi.getAi(userId), accountApi.getGoals(userId)]);
        if (!active) return;
        setAiAvailable(status.available);
        setConsent(status.consent);
        const text = goalState.text?.trim() || goalState.confirmed?.goal || null;
        setGoals(
          text
            ? {
                goal: text,
                minutesPerSession: goalState.confirmed?.minutesPerSession ?? null,
                daysPerWeek: goalState.confirmed?.daysPerWeek ?? null,
                likedWorkouts: goalState.confirmed?.likedWorkouts ?? null,
                dislikedWorkouts: goalState.confirmed?.dislikedWorkouts ?? null,
              }
            : null
        );
      } catch (e) {
        if (active) setNotice(e instanceof AccountRequestError ? e.message : 'Could not load today’s details.');
      }
    })();
    return () => {
      active = false;
    };
  }, [live, userId]);

  useEffect(() => {
    if (!userId || !live) return;
    void loadHistory();
  }, [live, loadHistory, userId]);

  useEffect(() => {
    if (historyCursor) void loadMore();
  }, [historyCursor, loadMore]);

  const maxHr = resolveMaxHr(hrZones, profile.birthYear, measured);
  const muted = { color: theme.colors.onSurfaceVariant };

  const candidates = useMemo(
    () =>
      saved.map((workout) => ({
        workout,
        intensity:
          declaredIntensityForSave(workout, {
            draft: aiById[workout.id]?.draft,
            thresholdPaceSecondsPer500m: threshold,
          }) ?? declaredTodayIntensity(workout, threshold),
      })),
    [aiById, saved, threshold]
  );

  const codeChoice = () => {
    const now = Date.now();
    return chooseTodayWorkouts(candidates, {
      now,
      history: loadHistoryFromAccount(history, now, maxHr),
      bestPaceSecondsPer500m: bestPacesFromAccount(history),
      thresholdPaceSecondsPer500m: threshold,
      usualStrokeRateSpm: usualStrokeRateFromAccount(history),
      feeling,
      otherTraining,
      goals,
      recentSessions: loadHistoryFromAccount(history, now, maxHr),
    });
  };

  const showCode = (list: RankedTodayWorkout[], extraNotice: string | null) => {
    if (list.length === 0) {
      setRestMessage('No saved or built-in workout fits today’s load. Rest today.');
      setMedicalHelp(false);
      setStep('rest');
      return;
    }
    setRanked(list);
    setIndex(0);
    setReason(list[0]?.reason ?? null);
    setNotice(extraNotice);
    setStep('choice');
  };

  const choose = async () => {
    setBusy(true);
    setNotice(null);
    setStep('choosing');
    const picked = codeChoice();
    if (picked.restOnly) {
      setRestMessage(picked.message);
      setMedicalHelp(picked.medicalHelp);
      setStep('rest');
      setBusy(false);
      return;
    }
    const shortlist = todayShortlist(picked.ranked);
    const useAi = Boolean(userId && live && aiAvailable && consent);
    if (!useAi) {
      showCode(todayShortlist(picked.ranked), null);
      setBusy(false);
      return;
    }
    try {
      const result = await Promise.race([
        accountApi.chooseTodayWorkout(userId!, {
          feeling,
          otherTraining,
          workoutIds: shortlist.map((entry) => entry.workout.id),
        }),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('timeout')), TODAY_PICK_TIMEOUT_MS);
        }),
      ]);
      if (result.restOnly) {
        setRestMessage(result.reason);
        setMedicalHelp(result.medicalHelp);
        setStep('rest');
        return;
      }
      const fromServer = result.shortlist
        .map((row) => picked.ranked.find((entry) => entry.workout.id === row.workout.id))
        .filter((entry): entry is RankedTodayWorkout => entry != null);
      const list = fromServer.length ? fromServer : picked.ranked;
      const chosenIndex = result.workout
        ? Math.max(
            0,
            list.findIndex((entry) => entry.workout.id === result.workout!.id)
          )
        : 0;
      setRanked(list);
      setIndex(chosenIndex);
      setReason(result.reason ?? list[chosenIndex]?.reason ?? null);
      setNotice(result.notice);
      setStep('choice');
    } catch (e) {
      const message =
        e instanceof AccountRequestError && e.kind !== 'offline'
          ? e.message
          : 'AI is unavailable right now';
      showCode(todayShortlist(picked.ranked), message);
    } finally {
      setBusy(false);
    }
  };

  const toggleConsent = async (enabled: boolean) => {
    if (!userId) return;
    setBusy(true);
    try {
      await accountApi.putAiConsent(userId, enabled);
      setConsent(enabled);
    } catch (e) {
      setNotice(e instanceof AccountRequestError ? e.message : 'Could not change AI.');
    } finally {
      setBusy(false);
    }
  };

  const current = ranked[index] ?? null;

  const showAnother = () => {
    if (ranked.length < 2) return;
    const next = (index + 1) % ranked.length;
    setIndex(next);
    setReason(ranked[next]?.reason ?? null);
  };

  return (
    <ScreenPanel title="Today’s workout" onClose={close} closeAccessibilityLabel="Close today’s workout">
      <View style={styles.column}>
        {step === 'questions' ? (
          <>
            <Text variant="bodyLarge" style={muted}>
              Two quick questions, then the app picks from saved and built-in workouts that fit
              today’s load.
            </Text>
            <Text variant="titleSmall">How do you feel?</Text>
            <View style={styles.wrap}>
              {FEELINGS.map((option) => (
                <Button
                  key={option.value}
                  mode={feeling === option.value ? 'contained' : 'outlined'}
                  onPress={() => setFeeling(option.value)}>
                  {option.label}
                </Button>
              ))}
            </View>
            <Text variant="titleSmall">Have you done other training in the last two days?</Text>
            <View style={styles.wrap}>
              {OTHER.map((option) => (
                <Button
                  key={option.value}
                  mode={otherTraining === option.value ? 'contained' : 'outlined'}
                  onPress={() => setOtherTraining(option.value)}>
                  {option.label}
                </Button>
              ))}
            </View>
            {userId && live && aiAvailable ? (
              <View style={styles.block}>
                <Text variant="bodyMedium" style={muted}>
                  {CONSENT}
                </Text>
                <View style={styles.row}>
                  <Text variant="bodyLarge">Use AI to choose today’s workout</Text>
                  <Switch value={consent} onValueChange={(value) => void toggleConsent(value)} disabled={busy} />
                </View>
              </View>
            ) : null}
            {notice ? <Notice message={notice} /> : null}
            <Button mode="contained" onPress={() => void choose()} disabled={busy}>
              Choose today’s workout
            </Button>
          </>
        ) : null}

        {step === 'choosing' ? <Text variant="bodyLarge">Choosing…</Text> : null}

        {step === 'choice' && current ? (
          <>
            {notice ? <Notice message={notice} /> : null}
            <Text variant="titleMedium">{current.workout.name}</Text>
            <Text variant="bodyMedium">{workoutDescription(current.workout)}</Text>
            <Text variant="bodySmall" style={muted}>
              {totalsLabel(current.workout)}
            </Text>
            {reason ? <Text variant="bodyLarge">{reason}</Text> : null}
            <StartBlocked reason={blocked} />
            <Button
              mode="contained"
              disabled={blocked != null}
              onPress={() => start(current.workout)}>
              Start
            </Button>
            <Button mode="contained-tonal" onPress={showAnother} disabled={ranked.length < 2}>
              Show another
            </Button>
            <Button
              mode="outlined"
              onPress={() => {
                setRestMessage('Rest today.');
                setMedicalHelp(false);
                setStep('rest');
              }}>
              Rest today
            </Button>
          </>
        ) : null}

        {step === 'rest' ? (
          <>
            <Notice
              tone={medicalHelp ? 'error' : 'info'}
              message={restMessage ?? (medicalHelp ? MEDICAL_HELP_MESSAGE : 'Rest today.')}
            />
            <Button mode="contained" onPress={close}>
              Done
            </Button>
          </>
        ) : null}

        <Text variant="bodySmall" style={muted}>
          {LOAD_LIMIT_NOTICE}
        </Text>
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
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  block: { gap: space.md },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.md },
});
