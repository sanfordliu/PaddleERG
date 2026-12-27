import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Switch, Text, useTheme } from 'react-native-paper';
import { AccountRequestError, accountApi } from '@/src/account/api';
import { bandExplainPayload } from '@/src/account/bandExplain';
import { Notice } from '@/src/components/Notice';
import { SettingsSection } from '@/src/components/settings/SettingsSection';
import { useAthleteStore } from '@/src/store/athleteStore';
import { currentUserId, useAuthStore } from '@/src/store/authStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { trainingContext, useTrainingStore } from '@/src/store/trainingStore';
import { space } from '@/src/theme';

const CONSENT =
  'Band explanations send the finished pace and heart rate numbers, an age range, and how the bands were worked out. A goals conversation sends your goal, answers, known sport and experience, and an age range. They go to Amazon Bedrock, starting in US East (N. Virginia). Processing may also run in Ohio or Oregon. Names, email, account IDs, Strava IDs, device names and second-by-second readings are not sent. AI stays off until you turn it on.';

/** Hidden while AI is off. Explains calculated bands; it never changes them. */
export function BandExplainSection() {
  const theme = useTheme();
  useAuthStore((s) => s.sessionUser);
  useAuthStore((s) => s.tokens);
  const userId = currentUserId();
  const sportType = useStravaStore((s) => s.sportType);
  const training = useTrainingStore();
  const hrZones = useAthleteStore((s) => s.hrZones);
  const [available, setAvailable] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [explanation, setExplanation] = useState<{
    meaning: string;
    basedOn: string;
    improve: string;
    oddWorkout: string | null;
  } | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      if (!userId) return;
      try {
        const status = await accountApi.getAi(userId);
        if (!live) return;
        setAvailable(status.available);
        setConsent(status.consent);
      } catch {
        if (live) setAvailable(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [userId]);

  if (!userId || !available) return null;

  const muted = { color: theme.colors.onSurfaceVariant };

  const toggle = async (enabled: boolean) => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await accountApi.putAiConsent(userId, enabled);
      setConsent(result.consent);
      if (!result.consent) setExplanation(null);
    } catch (e) {
      setNotice(e instanceof AccountRequestError ? e.message : 'Could not update AI settings.');
    } finally {
      setBusy(false);
    }
  };

  const explain = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const payload = bandExplainPayload(sportType, training, trainingContext(), hrZones);
      const result = await accountApi.explainBands(userId, payload);
      setExplanation(result.explanation);
      setNotice(result.notice);
    } catch (e) {
      setExplanation(null);
      setNotice(e instanceof AccountRequestError ? e.message : 'AI is unavailable right now.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection title="Band explanations" hint={CONSENT}>
      <View style={styles.content}>
        <View style={styles.row}>
          <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
            Use AI to explain these bands
          </Text>
          <Switch value={consent} onValueChange={(value) => void toggle(value)} disabled={busy} />
        </View>
        {consent ? (
          <Button mode="contained-tonal" onPress={() => void explain()} disabled={busy} style={styles.button}>
            Explain these bands
          </Button>
        ) : null}
        {notice ? <Notice message={notice} /> : null}
        {explanation ? (
          <View style={styles.copy}>
            <Text variant="bodyMedium" style={muted}>
              {explanation.meaning}
            </Text>
            <Text variant="bodyMedium" style={muted}>
              {explanation.basedOn}
            </Text>
            <Text variant="bodyMedium" style={muted}>
              {explanation.improve}
            </Text>
            {explanation.oddWorkout ? (
              <Text variant="bodyMedium" style={muted}>
                {explanation.oddWorkout} Only you can exclude a workout from bands.
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create({
  content: { marginHorizontal: space.md, gap: space.md },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: space.md,
  },
  button: { alignSelf: 'flex-start' },
  copy: { gap: space.sm },
});
