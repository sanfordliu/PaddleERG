import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { Button, Text, useTheme } from 'react-native-paper';
import { AccountRequestError, accountApi } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { oneLineGoal, type PlanState } from '@/src/account/plan';
import { Notice } from '@/src/components/Notice';
import { ActionTile } from '@/src/components/ActionTile';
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

/** Saved plans, each with its own goal, targets, and hidden AI consent. */
export function PlansTab() {
  const theme = useTheme();
  const focused = useIsFocused();
  useAuthStore((s) => s.sessionUser);
  useAuthStore((s) => s.tokens);
  const userId = currentUserId();
  const live = useAccountStore((s) => s.live);
  const gate = useCoachingAiGate();
  const sessionOpen = useWorkoutStore((s) => workoutSessionOpen(s.phase, s.leadIn != null));
  const [available, setAvailable] = useState(false);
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
    const [state, listed] = await Promise.all([accountApi.getGoals(userId), accountApi.listPlans(userId)]);
    setAvailable(state.ai.available);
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
        const [state, listed] = await Promise.all([accountApi.getGoals(userId), accountApi.listPlans(userId)]);
        if (!active) return;
        setAvailable(state.ai.available);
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

  const editPlan = (id: string) => {
    gate.request('plan', { planMode: 'edit', planId: id });
  };

  return (
    <View>
      <SettingsSection
        title="Your plans"
        hint="One plan runs at a time. Home shows that plan. Each plan keeps its own goal and progress.">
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
                Create Plan with AI
              </Button>
            ) : null}
            {plans.length === 0 ? (
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                No saved plans yet. Create a plan with AI to set a goal and workouts.
              </Text>
            ) : null}
            {plans.map((plan) => {
              const title = oneLineGoal(plan.goal);
              return (
                <ActionTile
                  key={plan.id}
                  title={title}
                  lines={[`${progressLabel(plan)}${plan.weeks ? ` · ${plan.weeks} weeks` : ''}`]}
                  badge={plan.active ? 'Active' : undefined}
                  highlight={plan.active}
                  onPress={() => void openPlan(plan.id)}
                  pressLabel={title}
                  onEdit={available ? () => editPlan(plan.id) : undefined}
                  editDisabled={busy || gate.busy}
                  onDelete={() => setPendingDelete(plan)}
                  deleteDisabled={busy}
                  activate={
                    plan.active
                      ? undefined
                      : {
                          label: 'Use this plan',
                          onPress: () => void choosePlan(plan.id),
                          disabled: busy,
                        }
                  }
                />
              );
            })}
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
                onPress={() => selected.id && editPlan(selected.id)}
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
      ) : null}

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
  review: { marginHorizontal: space.md },
  use: { alignSelf: 'flex-start' },
});
