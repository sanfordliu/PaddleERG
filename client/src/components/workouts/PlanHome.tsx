import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import { Notice } from '@/src/components/Notice';
import { BaselineReview } from '@/src/components/coach/BaselinePanel';
import { useCoachingAiGate } from '@/src/components/coach/useCoachingAiGate';
import { CoachingDisclaimerModal } from '@/src/components/settings/CoachingDisclaimerModal';
import { PlanWorkoutTile } from '@/src/components/workouts/WorkoutCard';
import { accountApi } from '@/src/account/api';
import { laterPlanSessions, nextPlanSession, oneLineGoal } from '@/src/account/plan';
import { useActivePlan } from '@/src/account/useActivePlan';
import { formatPace } from '@/src/metrics/catalog';
import { space } from '@/src/theme';
import { planSessionLines } from '@/src/workouts/planSessionLines';
import { useStartWorkout } from '@/src/workouts/useStartWorkout';

/** Goal, next workout, and later plan tiles. Empty states offer sign-in or a new AI plan. */
export function PlanHome() {
  const theme = useTheme();
  const { sessionBlocked, blockFor, noticeFor, start } = useStartWorkout();
  const { known, plan: visiblePlan, userId, live, checked, tokensLoaded } = useActivePlan();
  const gate = useCoachingAiGate();
  const [ai, setAi] = useState<{ userId: string; available: boolean } | null>(null);
  const next = nextPlanSession(visiblePlan);
  const later = laterPlanSessions(visiblePlan);
  const needsAi = Boolean(live && userId && known && !visiblePlan);

  useEffect(() => {
    let active = true;
    if (!needsAi || !userId) return;
    void accountApi
      .getGoals(userId)
      .then((state) => {
        if (active) setAi({ userId, available: state.ai.available });
      })
      .catch(() => {
        if (active) setAi({ userId, available: false });
      });
    return () => {
      active = false;
    };
  }, [needsAi, userId]);

  return (
    <View style={styles.column}>
      <BaselineReview />
      {visiblePlan?.pacesUpdated && !visiblePlan.sport ? (
        <Notice
          message={`Pace bands updated. Threshold moved from ${formatPace(visiblePlan.previousThresholdPaceSecondsPer500m ?? undefined)} to ${formatPace(visiblePlan.thresholdPaceSecondsPer500m ?? undefined)} /500m. Plan paces were recalculated from the same effort bands.`}
        />
      ) : null}
      {sessionBlocked ? (
        <Notice message="Finish the current workout before starting another." />
      ) : null}
      {visiblePlan && next ? (
        <>
          <View style={styles.goal}>
            <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
              Goal
            </Text>
            <Text variant="headlineSmall" style={[styles.goalText, { color: theme.colors.onSurface }]}>
              {oneLineGoal(visiblePlan.goal)}
            </Text>
          </View>
          <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
            Next workout
          </Text>
          <PlanWorkoutTile
            name={next.name}
            lines={planSessionLines(next)}
            highlight
            canStart={blockFor(next.workout) == null}
            notice={noticeFor(next.workout)}
            onStart={() => start(next.workout, next.id)}
          />
          {later.length > 0 ? (
            <>
              <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
                Later in the plan
              </Text>
              {later.map((session) => (
                <PlanWorkoutTile
                  key={session.id}
                  name={session.name}
                  lines={planSessionLines(session)}
                />
              ))}
            </>
          ) : null}
        </>
      ) : visiblePlan && !next ? (
        <Notice message="You finished every workout in this plan." />
      ) : (
        <PlanEmpty
          tokensLoaded={tokensLoaded}
          checked={checked}
          live={live}
          userId={userId}
          known={known}
          available={ai?.userId === userId && ai.available}
          aiKnown={!needsAi || ai?.userId === userId}
          notice={gate.notice}
          busy={gate.busy}
          onCreate={() => gate.request('plan', { planMode: 'new' })}
        />
      )}
      <CoachingDisclaimerModal
        visible={gate.visible}
        busy={gate.busy}
        onCancel={gate.cancel}
        onAccept={() => void gate.accept()}
      />
    </View>
  );
}

function PlanEmpty({
  tokensLoaded,
  checked,
  live,
  userId,
  known,
  available,
  aiKnown,
  notice,
  busy,
  onCreate,
}: {
  tokensLoaded: boolean;
  checked: boolean;
  live: boolean;
  userId: string | null;
  known: boolean;
  available: boolean;
  aiKnown: boolean;
  notice: string | null;
  busy: boolean;
  onCreate: () => void;
}) {
  const theme = useTheme();
  if (!tokensLoaded) return null;
  if (checked && !live) {
    return <Notice message="Account storage is not set up, so plans cannot be saved yet." />;
  }
  if (!userId) {
    return (
      <View style={styles.message}>
        <Text variant="bodyLarge" style={styles.center}>
          Sign in to keep a training plan with your account.
        </Text>
        <Button
          mode="contained"
          onPress={() => router.push({ pathname: '/sign-in', params: { from: 'plan' } })}>
          Sign in
        </Button>
      </View>
    );
  }
  if (!known || !aiKnown) return null;
  return (
    <View style={styles.empty}>
      {notice ? <Notice message={notice} /> : null}
      {available ? (
        <>
          <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
            No plan yet. Create a plan with AI to set a goal and workouts.
          </Text>
          <Button
            mode="contained-tonal"
            icon="flag-outline"
            onPress={onCreate}
            disabled={busy}>
            Create Plan with AI
          </Button>
        </>
      ) : (
        <Notice message="AI is switched off. You can still choose a saved plan in Settings → Plans." />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  column: {
    width: '100%',
    maxWidth: 1100,
    alignSelf: 'center',
    gap: space.md,
  },
  goal: { gap: space.xs, paddingTop: space.xs },
  goalText: { fontWeight: '700' },
  message: { alignItems: 'center', gap: space.lg, paddingVertical: space.xl },
  center: { textAlign: 'center' },
  empty: { gap: space.md, paddingTop: space.xs },
});
