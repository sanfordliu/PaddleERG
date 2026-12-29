import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { Button, Switch, Text, TextInput, useTheme } from 'react-native-paper';
import { AccountRequestError, accountApi } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { oneLineGoal, type PlanState } from '@/src/account/plan';
import { Notice } from '@/src/components/Notice';
import { useCoachingAiGate } from '@/src/components/coach/useCoachingAiGate';
import { CoachingDisclaimerModal } from '@/src/components/settings/CoachingDisclaimerModal';
import { SettingsSection } from '@/src/components/settings/SettingsSection';
import { ConfirmModal } from '@/src/components/workouts/ConfirmModal';
import { currentUserId, useAuthStore } from '@/src/store/authStore';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { workoutSessionOpen } from '@/src/workouts/deviceReconnect';
import { TargetsSection } from '@/src/components/settings/TargetsSection';
import { BaselineReview } from '@/src/components/coach/BaselinePanel';
import { refreshCoachingTargets } from '@/src/account/coachingTargets';
import { space } from '@/src/theme';

type SavedPlan = Awaited<ReturnType<typeof accountApi.listPlans>>['plans'][number];

function progressLabel(plan: SavedPlan): string {
  if (plan.nextIndex <= 0) return `Not started · ${plan.sessionCount} sessions`;
  if (plan.nextIndex >= plan.sessionCount) return `Finished · ${plan.sessionCount} sessions`;
  return `Session ${plan.nextIndex + 1} of ${plan.sessionCount}`;
}

/** Saved plans, the active goal, the longer training plan, targets, and hidden AI consent. */
export function PlansTab() {
  const theme = useTheme();
  const focused = useIsFocused();
  useAuthStore((s) => s.sessionUser);
  useAuthStore((s) => s.tokens);
  const userId = currentUserId();
  const live = useAccountStore((s) => s.live);
  const gate = useCoachingAiGate();
  const sessionOpen = useWorkoutStore((s) => workoutSessionOpen(s.phase, s.leadIn != null));
  const [text, setText] = useState('');
  const [trainingPlan, setTrainingPlan] = useState<string | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [available, setAvailable] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [plans, setPlans] = useState<SavedPlan[]>([]);
  const [selected, setSelected] = useState<PlanState | null>(null);
  const selectedId = useRef<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<SavedPlan | null>(null);

  const showSelected = (plan: PlanState | null) => {
    selectedId.current = plan?.id ?? null;
    setSelected(plan);
  };

  const load = async () => {
    if (!userId || !live) return;
    const [state, planReply, listed] = await Promise.all([
      accountApi.getGoals(userId),
      accountApi.getPlan(userId),
      accountApi.listPlans(userId),
    ]);
    setText(state.text ?? '');
    setTrainingPlan(planReply.plan?.accepted ? planReply.plan.trainingPlan?.trim() || null : null);
    setVersion(state.textVersion);
    setAvailable(state.ai.available);
    setConsent(state.ai.consent);
    setPlans(listed.plans);
    const id = selectedId.current;
    if (!id) return;
    if (!listed.plans.some((plan) => plan.id === id)) {
      showSelected(null);
      return;
    }
    const reply = await accountApi.getSavedPlan(userId, id);
    showSelected(reply.plan);
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      if (!focused || !userId || !live) return;
      try {
        const [state, planReply, listed] = await Promise.all([
          accountApi.getGoals(userId),
          accountApi.getPlan(userId),
          accountApi.listPlans(userId),
        ]);
        if (!active) return;
        setText(state.text ?? '');
        setTrainingPlan(planReply.plan?.accepted ? planReply.plan.trainingPlan?.trim() || null : null);
        setVersion(state.textVersion);
        setAvailable(state.ai.available);
        setConsent(state.ai.consent);
        setPlans(listed.plans);
        const id = selectedId.current;
        if (!id) return;
        if (!listed.plans.some((plan) => plan.id === id)) {
          showSelected(null);
          return;
        }
        const reply = await accountApi.getSavedPlan(userId, id);
        if (active) showSelected(reply.plan);
      } catch (e) {
        if (active) setNotice(e instanceof AccountRequestError ? e.message : 'Could not load plans.');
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

  const openPlan = (id: string) =>
    run(async () => {
      if (!userId) return;
      const reply = await accountApi.getSavedPlan(userId, id);
      showSelected(reply.plan);
    });

  const choosePlan = (id: string) =>
    run(async () => {
      if (!userId) return;
      if (sessionOpen) {
        setNotice('Finish the current workout before switching plans.');
        return;
      }
      await accountApi.activatePlan(userId, id);
      await refreshCoachingTargets(userId, true);
      showSelected(null);
      await load();
    });

  const removePlan = () =>
    run(async () => {
      if (!userId || !pendingDelete) return;
      if (sessionOpen && pendingDelete.active) {
        setNotice('Finish the current workout before deleting the running plan.');
        setPendingDelete(null);
        return;
      }
      await accountApi.deletePlan(userId, pendingDelete.id);
      await refreshCoachingTargets(userId, true);
      setPendingDelete(null);
      showSelected(null);
      await load();
    });

  return (
    <View>
      <SettingsSection
        title="Your plans"
        hint="One plan runs at a time. Home shows that plan. Other saved plans keep their progress.">
        {!live ? (
          <Notice message="Account storage is not set up, so plans cannot be saved yet." />
        ) : !userId ? (
          <Notice message="Sign in to save plans with your account and activity history." />
        ) : null}
        {notice || gate.notice ? <Notice message={notice ?? gate.notice ?? ''} /> : null}
        {userId && live && !available ? (
          <Notice message="AI is switched off. You can still choose or delete a saved plan." />
        ) : null}
        {userId && live ? (
          <View style={styles.block}>
            {available ? (
              <Button
                mode="contained-tonal"
                icon="flag-outline"
                onPress={() => gate.request('plan', { planMode: 'new' })}
                disabled={busy || gate.busy || plans.length >= 8}>
                New plan
              </Button>
            ) : null}
            {plans.length === 0 ? (
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                No saved plans yet. Start a plan to set a goal and workouts with AI.
              </Text>
            ) : null}
            {plans.map((plan) => (
              <View
                key={plan.id}
                style={[
                  styles.planRow,
                  {
                    backgroundColor: plan.active ? theme.colors.primaryContainer : theme.colors.surface,
                    borderColor: plan.active ? theme.colors.primary : theme.colors.outlineVariant,
                  },
                ]}>
                <Pressable
                  onPress={() => void openPlan(plan.id)}
                  accessibilityRole="button"
                  accessibilityLabel={oneLineGoal(plan.goal)}>
                  <View style={styles.rowTop}>
                    {plan.active ? (
                      <Text variant="labelSmall" style={[styles.badge, { color: theme.colors.onPrimary, backgroundColor: theme.colors.primary }]}>
                        Active
                      </Text>
                    ) : null}
                    <Text variant="titleSmall" style={[styles.rowTitle, { color: theme.colors.onSurface }]}>
                      {oneLineGoal(plan.goal)}
                    </Text>
                  </View>
                  <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    {progressLabel(plan)}
                    {plan.weeks ? ` · ${plan.weeks} weeks` : ''}
                  </Text>
                </Pressable>
                {!plan.active ? (
                  <Button
                    mode="text"
                    compact
                    onPress={() => void choosePlan(plan.id)}
                    disabled={busy}
                    style={styles.use}>
                    Use this plan
                  </Button>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
      </SettingsSection>

      {selected ? (
        <SettingsSection title="Plan">
          <View style={styles.block}>
            <Button mode="text" onPress={() => showSelected(null)} style={styles.use}>
              Your plans
            </Button>
            <Text variant="titleMedium" style={{ color: theme.colors.onSurface }}>
              {oneLineGoal(selected.goal)}
            </Text>
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
              Session {Math.min(selected.nextIndex + 1, selected.sessionCount)} of {selected.sessionCount}
              {plans.find((plan) => plan.id === selected.id)?.active
                ? '. This plan is running.'
                : '. Home is still running the active plan.'}
            </Text>
            {!plans.find((plan) => plan.id === selected.id)?.active ? (
              <Button mode="contained" onPress={() => selected.id && void choosePlan(selected.id)} disabled={busy}>
                Use this plan
              </Button>
            ) : null}
            {available ? (
              <Button
                mode="contained-tonal"
                onPress={() => selected.id && gate.request('plan', { planMode: 'edit', planId: selected.id })}
                disabled={busy || gate.busy}>
                Edit with AI
              </Button>
            ) : null}
            <Button
              mode="outlined"
              textColor={theme.colors.error}
              onPress={() => {
                const row = plans.find((plan) => plan.id === selected.id);
                if (row) setPendingDelete(row);
              }}
              disabled={busy}>
              Delete plan
            </Button>
            <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
              Goal
            </Text>
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
              {oneLineGoal(selected.goal)}
            </Text>
            {selected.trainingPlan ? (
              <>
                <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
                  Training plan
                </Text>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                  {selected.trainingPlan}
                </Text>
              </>
            ) : null}
          </View>
        </SettingsSection>
      ) : (
        <SettingsSection
          title="Goal"
          hint="This is the running plan’s goal. You can edit it here. The longer training plan stays below.">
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
                <Switch value={consent} disabled accessibilityLabel="Use AI for coaching" />
              </View>
            </View>
          ) : null}
        </SettingsSection>
      )}

      <View style={styles.review}>
        <BaselineReview />
      </View>

      <TargetsSection />

      <CoachingDisclaimerModal
        visible={gate.visible}
        busy={gate.busy}
        onCancel={gate.cancel}
        onAccept={() => void gate.accept()}
      />
      <ConfirmModal
        visible={pendingDelete != null}
        title="Delete this plan?"
        message={
          pendingDelete
            ? `${oneLineGoal(pendingDelete.goal)} will be removed.${
                pendingDelete.active
                  ? ' Home will have no plan until you choose another.'
                  : ' The running plan stays as it is.'
              } Finished workouts stay in history.`
            : ''
        }
        keepLabel="Keep"
        confirmLabel="Delete"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void removePlan()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: space.md, marginHorizontal: space.md },
  plan: { gap: space.xs },
  review: { marginHorizontal: space.md },
  planRow: {
    borderWidth: 1,
    borderRadius: 12,
    padding: space.md,
    gap: space.xs,
  },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  rowTitle: { flex: 1, fontWeight: '700' },
  badge: {
    overflow: 'hidden',
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 2,
    fontWeight: '700',
  },
  use: { alignSelf: 'flex-start' },
  hidden: {
    display: 'none',
    height: 0,
    width: 0,
    overflow: 'hidden',
    opacity: 0,
  },
});
