import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text, useTheme } from 'react-native-paper';
import { Notice } from '@/src/components/Notice';
import { BaselineReview } from '@/src/components/coach/BaselinePanel';
import { ErgStartNotice } from '@/src/components/workouts/ErgStartNotice';
import { PlanWorkoutTile } from '@/src/components/workouts/WorkoutCard';
import { useAccountStore } from '@/src/account/accountStore';
import { accountApi } from '@/src/account/api';
import { useCoachingCache } from '@/src/account/coachingCache';
import { laterPlanSessions, nextPlanSession, oneLineGoal, type PlanState } from '@/src/account/plan';
import { formatPace } from '@/src/metrics/catalog';
import { selectAuthUserId, useAuthStore } from '@/src/store/authStore';
import { space } from '@/src/theme';
import { planSessionLines } from '@/src/workouts/planSessionLines';
import { useStartWorkout } from '@/src/workouts/useStartWorkout';

/** Goal, next workout, and later plan tiles. */
export function PlanHome() {
  const theme = useTheme();
  const { blocked, start } = useStartWorkout();
  const canStart = blocked == null;
  const userId = useAuthStore(selectAuthUserId);
  const live = useAccountStore((s) => s.live);
  const focused = useIsFocused();
  const [plan, setPlan] = useState<PlanState | null>(null);
  useEffect(() => {
    let active = true;
    if (!focused || !live || !userId) {
      return;
    }
    void accountApi
      .getPlan(userId)
      .then((reply) => {
        if (active) setPlan(reply.plan);
      })
      .catch(() => {
        if (active) setPlan(null);
      });
    return () => {
      active = false;
    };
  }, [focused, live, userId]);
  const cachedPlan = useCoachingCache((s) => (s.userId === userId ? s.plan : null));
  const currentPlan =
    cachedPlan &&
    (cachedPlan.sport || plan?.sport) &&
    (!plan || cachedPlan.version >= plan.version)
      ? cachedPlan
      : plan;
  const visiblePlan = live && userId ? currentPlan : null;
  const next = nextPlanSession(visiblePlan);
  const later = laterPlanSessions(visiblePlan);

  return (
    <View style={styles.column}>
      <BaselineReview />
      {visiblePlan?.pacesUpdated && !visiblePlan.sport ? (
        <Notice
          message={`Pace bands updated. Threshold moved from ${formatPace(visiblePlan.previousThresholdPaceSecondsPer500m ?? undefined)} to ${formatPace(visiblePlan.thresholdPaceSecondsPer500m ?? undefined)} /500m. Plan paces were recalculated from the same effort bands.`}
        />
      ) : null}
      <ErgStartNotice />
      {blocked === 'session' ? (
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
            canStart={canStart}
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
      ) : live && userId ? (
        <Notice message="Start or choose a plan in Settings → Plans." />
      ) : null}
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
});
