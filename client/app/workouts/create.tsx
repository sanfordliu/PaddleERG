import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Switch, Text, useTheme } from 'react-native-paper';
import { AccountRequestError, accountApi } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { Notice } from '@/src/components/Notice';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { currentUserId, useAuthStore } from '@/src/store/authStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import { space } from '@/src/theme';
import { totalsLabel, workoutDescription } from '@/src/workouts/core/labels';
import { useWorkoutPreviewStore } from '@/src/workouts/previewStore';
import type { AiWorkoutDraft, StructuredWorkout } from '@paddleerg/shared';
import { LOAD_LIMIT_NOTICE } from '@paddleerg/shared';

const CONSENT =
  'Creating workouts sends confirmed goals, finished pace and heart rate bands, an age range, recent PaddleERG training summaries, and today’s allowed load. It goes to Amazon Bedrock, starting in US East (N. Virginia). Processing may also run in Ohio or Oregon. Names, email, account IDs, Strava IDs, device names and second-by-second readings are not sent. Workout names are written by the app.';

interface Offer {
  workout: StructuredWorkout;
  draft: AiWorkoutDraft;
  why: string;
  source: 'ai' | 'built-in';
  heartRateGuidance: string | null;
  effortLabels: string[];
}

export default function CreateWorkoutsScreen() {
  const theme = useTheme();
  useAuthStore((s) => s.sessionUser);
  useAuthStore((s) => s.tokens);
  const userId = currentUserId();
  const live = useAccountStore((s) => s.live);
  const sport = useStravaStore((s) => s.sportType);
  const threshold = useTrainingStore((s) => s.bands[sport]?.value ?? null);
  const [available, setAvailable] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [offers, setOffers] = useState<Offer[]>([]);
  const setPreview = useWorkoutPreviewStore((s) => s.setPreview);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/workouts');
  };

  useEffect(() => {
    let liveLoad = true;
    void (async () => {
      if (!userId || !live) return;
      try {
        const status = await accountApi.getAi(userId);
        if (!liveLoad) return;
        setAvailable(status.available);
        setConsent(status.consent);
      } catch (e) {
        if (liveLoad) {
          setNotice(e instanceof AccountRequestError ? e.message : 'Could not load AI status.');
        }
      }
    })();
    return () => {
      liveLoad = false;
    };
  }, [live, userId]);

  const muted = { color: theme.colors.onSurfaceVariant };

  const toggleConsent = async (enabled: boolean) => {
    if (!userId) return;
    setBusy(true);
    setNotice(null);
    try {
      await accountApi.putAiConsent(userId, enabled);
      setConsent(enabled);
    } catch (e) {
      setNotice(e instanceof AccountRequestError ? e.message : 'Could not change AI.');
    } finally {
      setBusy(false);
    }
  };

  const generate = async () => {
    if (!userId) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await accountApi.generateWorkouts(userId);
      setOffers(result.workouts);
      setNotice(result.notice);
    } catch (e) {
      setNotice(e instanceof AccountRequestError ? e.message : 'Could not create workouts.');
    } finally {
      setBusy(false);
    }
  };

  const openPreview = (offer: Offer) => {
    setPreview({
      workout: offer.workout,
      draft: offer.source === 'ai' ? offer.draft : null,
      why: offer.why,
      source: offer.source,
      heartRateGuidance: offer.heartRateGuidance,
      effortLabels: offer.effortLabels,
      thresholdPaceSecondsPer500m: threshold,
    });
    router.push({ pathname: '/workouts/edit', params: { preview: '1' } });
  };

  return (
    <ScreenPanel title="Create workouts" onClose={close} closeAccessibilityLabel="Close create workouts">
      <View style={styles.column}>
        <Text variant="bodyLarge" style={muted}>
          AI designs a few workouts from your confirmed goals, bands and recent training. Code sets
          the paces, names and load checks. You preview each one in the normal editor, change
          anything, and save.
        </Text>

        {!live ? (
          <Notice message="Account storage is not set up, so AI workouts cannot be created yet." />
        ) : !userId ? (
          <Notice message="Sign in to create workouts from your goals, bands and history." />
        ) : null}

        {notice ? <Notice message={notice} /> : null}

        {userId && live && !available ? (
          <Notice message="AI is switched off. You can still build a workout yourself or start a built-in one." />
        ) : null}

        {userId && live && available ? (
          <View style={styles.block}>
            <Text variant="bodyMedium" style={muted}>
              {CONSENT}
            </Text>
            <View style={styles.row}>
              <Text variant="bodyLarge">Use AI to create workouts</Text>
              <Switch value={consent} onValueChange={(value) => void toggleConsent(value)} disabled={busy} />
            </View>
            {consent ? (
              <Button mode="contained" onPress={() => void generate()} disabled={busy}>
                Create workouts
              </Button>
            ) : null}
          </View>
        ) : null}

        {offers.map((offer) => (
          <View key={offer.workout.id} style={[styles.card, { borderColor: theme.colors.outlineVariant }]}>
            <Text variant="titleMedium">{offer.workout.name}</Text>
            <Text variant="bodyMedium">{workoutDescription(offer.workout)}</Text>
            <Text variant="bodySmall" style={muted}>
              {totalsLabel(offer.workout)}
            </Text>
            {offer.workout.blocks.some((b) => b.steps.some((s) => s.kind === 'paddle' && !s.target)) ? (
              <Text variant="bodySmall" style={muted}>
                Effort: {offer.effortLabels.filter((label) => !label.includes(' rest')).join(', ')}
              </Text>
            ) : null}
            {offer.heartRateGuidance ? (
              <Text variant="bodySmall" style={muted}>
                {offer.heartRateGuidance}
              </Text>
            ) : null}
            <Text variant="bodyMedium">{offer.why}</Text>
            <Button mode="contained-tonal" onPress={() => openPreview(offer)}>
              Preview in editor
            </Button>
          </View>
        ))}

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
  card: { borderWidth: 1, borderRadius: 12, padding: space.md, gap: space.sm },
  block: { gap: space.md },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.md },
});
