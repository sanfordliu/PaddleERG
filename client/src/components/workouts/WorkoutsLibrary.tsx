import { router, useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { Button, IconButton, Text, TouchableRipple, useTheme } from 'react-native-paper';
import { Notice } from '@/src/components/Notice';
import { SavedPlanOverview } from '@/src/components/coach/SavedPlanOverview';
import { useCoachingAiGate } from '@/src/components/coach/useCoachingAiGate';
import { CoachingDisclaimerModal } from '@/src/components/settings/CoachingDisclaimerModal';
import { useAccountStore } from '@/src/account/accountStore';
import { useCoachingCache } from '@/src/account/coachingCache';
import {
  BaselinePlanChoices,
  BaselineReview,
  EFFORT_LABELS,
} from '@/src/components/coach/BaselinePanel';
import { accountApi } from '@/src/account/api';
import {
  laterPlanSessions,
  nextPlanSession,
  planSessionPace,
  previousPlanWorkout,
  type PlanSession,
  type PlanState,
} from '@/src/account/plan';
import { formatPace } from '@/src/metrics/catalog';
import { apiUrl } from '@/src/strava/config';
import { selectAuthUserId, useAuthStore } from '@/src/store/authStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import {
  BUILT_IN_WORKOUTS,
  convertAiDraft,
  isBaselineTest,
  TRAINING_EFFORTS,
  workoutMatchesDraft,
  type TrainingEffort,
} from '@paddleerg/shared';
import { useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import { space } from '@/src/theme';
import { formatClock, totalsLabel, workoutDescription } from '@/src/workouts/core/labels';
import { FREE_PADDLE_NAME } from '@/src/workouts/freePaddle';
import { useStartWorkout } from '@/src/workouts/useStartWorkout';

const TWO_COLUMN_BREAKPOINT = 900;

/** Built-in and saved workouts. Start stays off until an erg is connected. */
export function WorkoutsLibrary() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const wide = width >= TWO_COLUMN_BREAKPOINT;
  const workouts = useWorkoutLibraryStore((s) => s.workouts);
  const unreadable = useWorkoutLibraryStore((s) => s.unreadable.length);
  const hydrated = useWorkoutLibraryStore((s) => s.hydrated);
  const { blocked, start, startFreePaddle } = useStartWorkout();
  const canStart = blocked == null;
  const gate = useCoachingAiGate();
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
  // Follow changes made by baseline actions and uploads.
  const currentPlan =
    cachedPlan &&
    (cachedPlan.sport || plan?.sport) &&
    (!plan || cachedPlan.version >= plan.version)
      ? cachedPlan
      : plan;
  const visiblePlan = live && userId ? currentPlan : null;
  const next = nextPlanSession(visiblePlan);
  const later = visiblePlan?.pacesUpdated
    ? laterPlanSessions(visiblePlan)
    : visiblePlan?.sport
      ? laterPlanSessions(visiblePlan)
      : [];
  const followingPlan = Boolean(visiblePlan && next);

  return (
    <View style={styles.column}>
      <BaselineReview />
      {visiblePlan?.pacesUpdated && !visiblePlan.sport ? (
        <Notice
          message={`Pace bands updated. Threshold moved from ${formatPace(visiblePlan.previousThresholdPaceSecondsPer500m ?? undefined)} to ${formatPace(visiblePlan.thresholdPaceSecondsPer500m ?? undefined)} /500m. Plan paces were recalculated from the same effort bands.`}
        />
      ) : null}
      {visiblePlan && next ? (
        <View
          style={[
            styles.plan,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
          ]}>
          <Text variant="titleSmall" style={{ color: theme.colors.onSurfaceVariant }}>
            Your plan
          </Text>
          {visiblePlan.trainingPlan ? (
            <SavedPlanOverview goal={visiblePlan.goal} trainingPlan={visiblePlan.trainingPlan} />
          ) : (
            <Text variant="titleMedium" style={styles.name}>
              {visiblePlan.goal}
            </Text>
          )}
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {[
              visiblePlan.weeks ? `${visiblePlan.weeks} weeks` : null,
              visiblePlan.daysPerWeek ? `${visiblePlan.daysPerWeek} times a week` : null,
              `Session ${visiblePlan.nextIndex + 1} of ${visiblePlan.sessionCount}`,
              visiblePlan.thresholdPaceSecondsPer500m &&
              visiblePlan.baseline?.protocol !== 'beginner'
                ? `Threshold ${formatPace(visiblePlan.thresholdPaceSecondsPer500m)} /500m`
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
            Next workout
          </Text>
          <WorkoutCard
            name={next.name}
            lines={planSessionLines(next, visiblePlan)}
            wide={false}
            canStart={canStart}
            onStart={() => start(next.workout, next.id)}
          />
          <BaselinePlanChoices plan={visiblePlan} onChange={setPlan} />
          {later.length > 0 ? (
            <>
              <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
                Later in the plan
              </Text>
              {later.map((session) => (
                <View
                  key={session.id}
                  style={[
                    styles.card,
                    { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
                  ]}>
                  <View style={styles.cardText}>
                    <View style={styles.cardTextInner}>
                      <Text variant="titleMedium" style={styles.name}>
                        {session.name}
                      </Text>
                      {planSessionLines(session, visiblePlan).map((line) => (
                        <Text key={line} variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                          {line}
                        </Text>
                      ))}
                    </View>
                  </View>
                </View>
              ))}
            </>
          ) : null}
        </View>
      ) : visiblePlan && !next ? (
        <Notice message="You finished every workout in this plan. Plan with AI can write a new one." />
      ) : null}
      <Button
        mode="contained"
        icon="plus"
        contentStyle={styles.newButton}
        style={wide ? styles.newButtonWide : styles.newButtonFull}
        onPress={() => router.push('/workouts/edit')}>
        New workout
      </Button>
      <PlanAiButton wide={wide} busy={gate.busy} onPress={() => gate.request('plan')} />
      <CreateAiButton wide={wide} busy={gate.busy} onPress={() => gate.request('workout')} />
      {gate.notice ? <Notice message={gate.notice} /> : null}
      {visiblePlan ? (
        <Text
          accessibilityRole="link"
          onPress={() => router.push('/workouts/choose')}
          style={[styles.choose, { color: theme.colors.secondary }]}>
          Choose a workout without following the plan
        </Text>
      ) : null}
      <CoachingDisclaimerModal
        visible={gate.visible}
        busy={gate.busy}
        onCancel={gate.cancel}
        onAccept={() => void gate.accept()}
      />
      <PaceUpdateNotice />
      {blocked === 'session' ? (
        <Notice message="Finish the current workout before starting another." />
      ) : null}
      {unreadable > 0 ? (
        <Notice
          tone="warning"
          message={`${unreadable} saved ${unreadable === 1 ? 'workout' : 'workouts'} can’t be opened in this version of the app. Nothing was deleted.`}
        />
      ) : null}

      <Text variant="titleSmall" style={{ color: theme.colors.onSurfaceVariant }}>
        Workouts
      </Text>
      <View style={styles.list}>
        <WorkoutCard
          name={FREE_PADDLE_NAME}
          lines={['Just start paddling', 'No steps or targets']}
          wide={wide}
          canStart={canStart}
          onStart={startFreePaddle}
        />
        {followingPlan
          ? null
          : BUILT_IN_WORKOUTS.map(({ workout }) => (
              <WorkoutCard
                key={workout.id}
                name={workout.name}
                lines={[workoutDescription(workout), totalsLabel(workout)]}
                wide={wide}
                canStart={canStart}
                onStart={() => start(workout)}
                onOpen={() =>
                  router.push({ pathname: '/workouts/edit', params: { id: workout.id } })
                }
              />
            ))}
        {followingPlan
          ? null
          : workouts.map((workout) => (
              <WorkoutCard
                key={workout.id}
                name={workout.name}
                lines={[workoutDescription(workout), totalsLabel(workout)]}
                wide={wide}
                canStart={canStart}
                onStart={() => start(workout)}
                onOpen={() =>
                  router.push({ pathname: '/workouts/edit', params: { id: workout.id } })
                }
              />
            ))}
      </View>
      {!followingPlan && workouts.length === 0 && hydrated ? (
        <Text variant="bodySmall" style={[styles.hint, { color: theme.colors.onSurfaceVariant }]}>
          No saved workouts yet. Tap New workout to build one from steps and repeats.
        </Text>
      ) : null}
      <Text
        accessibilityRole="link"
        onPress={() => router.push('/history')}
        style={[styles.history, { color: theme.colors.onSurfaceVariant }]}>
        History
      </Text>
    </View>
  );
}

function PlanAiButton({
  wide,
  busy,
  onPress,
}: {
  wide: boolean;
  busy: boolean;
  onPress: () => void;
}) {
  const live = useAccountStore((s) => s.live);
  const userId = useAuthStore(selectAuthUserId);
  const [aiOn, setAiOn] = useState(false);
  useEffect(() => {
    let active = true;
    void fetch(apiUrl('/api/config'))
      .then((res) => res.json())
      .then((body: { ai?: unknown }) => {
        if (active) setAiOn(body.ai === true);
      })
      .catch(() => {
        if (active) setAiOn(false);
      });
    return () => {
      active = false;
    };
  }, []);
  if (!live || !userId || !aiOn) return null;
  return (
    <Button
      mode="contained-tonal"
      icon="flag-outline"
      contentStyle={styles.newButton}
      style={wide ? styles.newButtonWide : styles.newButtonFull}
      disabled={busy}
      onPress={onPress}>
      Plan with AI
    </Button>
  );
}

function CreateAiButton({
  wide,
  busy,
  onPress,
}: {
  wide: boolean;
  busy: boolean;
  onPress: () => void;
}) {
  const live = useAccountStore((s) => s.live);
  const userId = useAuthStore(selectAuthUserId);
  const [aiOn, setAiOn] = useState(false);
  useEffect(() => {
    let active = true;
    void fetch(apiUrl('/api/config'))
      .then((res) => res.json())
      .then((body: { ai?: unknown }) => {
        if (active) setAiOn(body.ai === true);
      })
      .catch(() => {
        if (active) setAiOn(false);
      });
    return () => {
      active = false;
    };
  }, []);
  if (!live || !userId || !aiOn) return null;
  return (
    <Button
      mode="contained-tonal"
      icon="auto-fix"
      contentStyle={styles.newButton}
      style={wide ? styles.newButtonWide : styles.newButtonFull}
      disabled={busy}
      onPress={onPress}>
      Create with AI
    </Button>
  );
}

function planSessionLines(session: PlanSession, plan: PlanState): string[] {
  if (isBaselineTest(session.workout)) {
    return [
      session.workout.coaching?.test === 'beginner'
        ? 'Warm-up, three progressive stages, cool-down'
        : 'Warm-up, 4-minute best effort, cool-down',
      totalsLabel(session.workout),
    ];
  }
  if (plan.sport && session.workout.coaching) {
    const efforts = (session.workout.coaching.efforts ?? []).filter(
      (effort): effort is TrainingEffort => effort !== 'rest'
    );
    const main = efforts.reduce<TrainingEffort | null>(
      (hardest, effort) =>
        hardest == null || TRAINING_EFFORTS.indexOf(effort) > TRAINING_EFFORTS.indexOf(hardest)
          ? effort
          : hardest,
      null
    );
    const limited =
      plan.baseline?.protocol === 'beginner' && (main === 'threshold' || main === 'hard')
        ? 'steady'
        : main;
    const targets = limited ? session.workout.coaching.targets?.[limited] : undefined;
    const lines = [workoutDescription(session.workout), totalsLabel(session.workout)];
    if (limited) {
      lines.push(
        targets
          ? [
              `${EFFORT_LABELS[limited]}: ${formatPace(targets.pace.lo)}–${formatPace(targets.pace.hi)} /500m`,
              targets.power ? `${targets.power.lo}–${targets.power.hi} W` : null,
              targets.spm ? `${targets.spm.lo}–${targets.spm.hi} SPM` : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : plan.skippedBaseline
            ? `${EFFORT_LABELS[limited]} effort. Go by how it feels.`
            : `${EFFORT_LABELS[limited]} effort. Targets will be set after your baseline test.`
      );
    }
    return lines;
  }
  const lines = [workoutDescription(session.workout), totalsLabel(session.workout)];
  if (!plan.pacesUpdated) return lines;
  const previous = previousPlanWorkout(session, plan.previousThresholdPaceSecondsPer500m);
  const before = previous ? planSessionPace(previous) : null;
  const now = planSessionPace(session.workout);
  if (before != null && now != null && before !== now) {
    lines.push(`Was ${formatClock(before)} before the band change`);
  }
  return lines;
}

function PaceUpdateNotice() {
  const workouts = useWorkoutLibraryStore((s) => s.workouts);
  const aiById = useWorkoutLibraryStore((s) => s.aiById);
  const saveWorkout = useWorkoutLibraryStore((s) => s.saveWorkout);
  const sport = useStravaStore((s) => s.sportType);
  const threshold = useTrainingStore((s) => s.bands[sport]?.value ?? null);
  const stale = workouts.filter((workout) => {
    const ai = aiById[workout.id];
    if (!ai || ai.edited) return false;
    if (ai.thresholdPaceSecondsPer500m === threshold) return false;
    return workoutMatchesDraft(workout, ai.draft, ai.thresholdPaceSecondsPer500m);
  });
  if (stale.length === 0) return null;
  return (
    <Notice
      message={
        stale.length === 1
          ? 'A pace band changed. Update the pace targets on the AI workout you have not edited?'
          : `A pace band changed. Update the pace targets on ${stale.length} AI workouts you have not edited?`
      }
      actions={[
        {
          label: 'Update paces',
          onPress: () => {
            for (const workout of stale) {
              const ai = aiById[workout.id];
              if (!ai) continue;
              const converted = convertAiDraft(ai.draft, {
                id: workout.id,
                thresholdPaceSecondsPer500m: threshold,
              });
              if (!converted.ok) continue;
              saveWorkout(converted.workout, {
                ...ai,
                edited: false,
                thresholdPaceSecondsPer500m: threshold,
              });
            }
          },
        },
      ]}
    />
  );
}

function WorkoutCard({
  name,
  lines,
  wide,
  canStart,
  onStart,
  onOpen,
}: {
  name: string;
  lines: string[];
  wide: boolean;
  canStart: boolean;
  onStart: () => void;
  onOpen?: () => void;
}) {
  const theme = useTheme();
  const body = (
    <View style={styles.cardTextInner}>
      <Text variant="titleMedium" style={styles.name}>
        {name}
      </Text>
      {lines.map((line) => (
        <Text key={line} variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          {line}
        </Text>
      ))}
    </View>
  );
  return (
    <View
      style={[
        styles.card,
        wide ? styles.cardWide : null,
        { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
      ]}>
      {onOpen ? (
        <TouchableRipple
          style={styles.cardText}
          accessibilityRole="button"
          accessibilityLabel={`Edit ${name}`}
          onPress={onOpen}>
          {body}
        </TouchableRipple>
      ) : (
        <View style={styles.cardText}>{body}</View>
      )}
      <IconButton
        icon="play"
        mode="contained"
        size={22}
        containerColor={canStart ? theme.colors.primary : theme.colors.secondaryContainer}
        iconColor={canStart ? theme.colors.onPrimary : theme.colors.onSurfaceVariant}
        disabled={!canStart}
        accessibilityLabel={`Start ${name}`}
        onPress={onStart}
      />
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
  newButton: { minHeight: 48 },
  newButtonWide: { alignSelf: 'flex-start', minWidth: 220 },
  newButtonFull: { alignSelf: 'stretch' },
  list: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  card: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 16,
    overflow: 'hidden',
    paddingRight: space.sm,
  },
  cardWide: { width: '48.5%' },
  cardText: { flex: 1 },
  cardTextInner: { paddingVertical: space.md, paddingHorizontal: space.lg, gap: 2 },
  name: { fontWeight: '700' },
  hint: { textAlign: 'center' },
  history: { textAlign: 'center', fontWeight: '700', paddingVertical: space.lg },
  plan: { borderWidth: 1, borderRadius: 16, padding: space.md, gap: space.sm },
  choose: { textAlign: 'center', fontWeight: '700', paddingVertical: space.sm },
});
