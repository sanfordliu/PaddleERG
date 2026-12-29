import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { Button, Switch, Text, TextInput, useTheme } from 'react-native-paper';
import { AccountRequestError, accountApi } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { Notice } from '@/src/components/Notice';
import { useCoachingAiGate } from '@/src/components/coach/useCoachingAiGate';
import { CoachingDisclaimerModal } from '@/src/components/settings/CoachingDisclaimerModal';
import { SettingsSection } from '@/src/components/settings/SettingsSection';
import { currentUserId, useAuthStore } from '@/src/store/authStore';
import { TargetsSection } from '@/src/components/settings/TargetsSection';
import { BaselineReview } from '@/src/components/coach/BaselinePanel';
import { space } from '@/src/theme';

/** Free-form goal, the accepted training plan, targets, and hidden AI consent. */
export function CoachingTab() {
  const theme = useTheme();
  const focused = useIsFocused();
  useAuthStore((s) => s.sessionUser);
  useAuthStore((s) => s.tokens);
  const userId = currentUserId();
  const live = useAccountStore((s) => s.live);
  const gate = useCoachingAiGate();
  const [text, setText] = useState('');
  const [trainingPlan, setTrainingPlan] = useState<string | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [available, setAvailable] = useState(false);
  /** Stored Coaching AI consent. Hidden on this screen; still loaded and kept. */
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    if (!userId || !live) return;
    const [state, planReply] = await Promise.all([accountApi.getGoals(userId), accountApi.getPlan(userId)]);
    setText(state.text ?? '');
    setTrainingPlan(planReply.plan?.accepted ? planReply.plan.trainingPlan?.trim() || null : null);
    setVersion(state.textVersion);
    setAvailable(state.ai.available);
    setConsent(state.ai.consent);
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      if (!focused || !userId || !live) return;
      try {
        const [state, planReply] = await Promise.all([accountApi.getGoals(userId), accountApi.getPlan(userId)]);
        if (!active) return;
        setText(state.text ?? '');
        setTrainingPlan(planReply.plan?.accepted ? planReply.plan.trainingPlan?.trim() || null : null);
        setVersion(state.textVersion);
        setAvailable(state.ai.available);
        setConsent(state.ai.consent);
      } catch (e) {
        if (active) setNotice(e instanceof AccountRequestError ? e.message : 'Could not load coaching details.');
      }
    })();
    return () => {
      active = false;
    };
  }, [focused, live, userId]);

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

  const save = () =>
    run(async () => {
      if (!userId) return;
      const saved = await accountApi.putGoals(userId, { text, version });
      setText(saved.text ?? text);
      setVersion(saved.version);
      await load();
    });

  return (
    <View>
      <SettingsSection
        title="Goal"
        hint="Tell the coach what you want to achieve to get a one-line goal and a training plan. You can also edit your goal here.">
        {!live ? (
          <Notice message="Account storage is not set up, so goals cannot be saved yet." />
        ) : !userId ? (
          <Notice message="Sign in to save a goal with your account and activity history." />
        ) : null}
        {notice || gate.notice ? <Notice message={notice ?? gate.notice ?? ''} /> : null}
        {userId && live && !available ? (
          <Notice message="AI is switched off. You can still write and save a goal yourself." />
        ) : null}
        {userId && live ? (
          <View style={styles.block}>
            {available ? (
              <Button
                mode="contained-tonal"
                icon="flag-outline"
                onPress={() => gate.request('goal')}
                disabled={busy || gate.busy}>
                Set goal with AI
              </Button>
            ) : null}
            <TextInput
              mode="outlined"
              label="Your goal"
              value={text}
              onChangeText={setText}
              multiline
              accessibilityLabel="Your goal"
            />
            <Button mode="contained" onPress={() => void save()} disabled={busy}>
              Save goal
            </Button>
            {trainingPlan ? (
              <View style={styles.plan}>
                <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
                  Training plan
                </Text>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                  {trainingPlan}
                </Text>
              </View>
            ) : null}
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              pointerEvents="none"
              style={styles.hidden}>
              <Switch
                value={consent}
                disabled
                accessibilityLabel="Use AI for coaching"
              />
            </View>
          </View>
        ) : null}
      </SettingsSection>

      <View style={styles.review}>
        <BaselineReview />
      </View>

      <TargetsSection
        onCreatePlan={userId && live && available ? () => gate.request('plan') : undefined}
      />

      <CoachingDisclaimerModal
        visible={gate.visible}
        busy={gate.busy}
        onCancel={gate.cancel}
        onAccept={() => void gate.accept()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: space.md, marginHorizontal: space.md },
  plan: { gap: space.xs },
  review: { marginHorizontal: space.md },
  hidden: {
    display: 'none',
    height: 0,
    width: 0,
    overflow: 'hidden',
    opacity: 0,
  },
});
