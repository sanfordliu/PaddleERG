import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { Button, IconButton, Text, TouchableRipple, useTheme } from 'react-native-paper';
import { Notice } from '@/src/components/Notice';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { useCoachingAiGate } from '@/src/components/coach/useCoachingAiGate';
import { CoachingDisclaimerModal } from '@/src/components/settings/CoachingDisclaimerModal';
import { StartBlocked } from '@/src/components/workouts/StartBlocked';
import { useAccountStore } from '@/src/account/accountStore';
import { apiUrl } from '@/src/strava/config';
import { currentUserId } from '@/src/store/authStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import { BUILT_IN_WORKOUTS, convertAiDraft, workoutMatchesDraft } from '@paddleerg/shared';
import { useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import { space } from '@/src/theme';
import type { StructuredWorkout } from '@/src/workouts/core/format';
import { totalsLabel, workoutDescription } from '@/src/workouts/core/labels';
import { useStartWorkout } from '@/src/workouts/useStartWorkout';

const TWO_COLUMN_BREAKPOINT = 900;

export default function WorkoutsScreen() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const wide = width >= TWO_COLUMN_BREAKPOINT;
  const workouts = useWorkoutLibraryStore((s) => s.workouts);
  const unreadable = useWorkoutLibraryStore((s) => s.unreadable.length);
  const hydrated = useWorkoutLibraryStore((s) => s.hydrated);
  const { blocked, start } = useStartWorkout();
  const gate = useCoachingAiGate();

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  return (
    <ScreenPanel title="Workouts" onClose={close}>
      <View style={styles.column}>
        <Button
          mode="contained"
          icon="plus"
          contentStyle={styles.newButton}
          style={wide ? styles.newButtonWide : null}
          onPress={() => router.push('/workouts/edit')}>
          New workout
        </Button>
        <Button
          mode="contained-tonal"
          icon="calendar-today"
          contentStyle={styles.newButton}
          style={wide ? styles.newButtonWide : null}
          onPress={() => router.push('/workouts/today')}>
          Choose today’s workout
        </Button>
        <CreateAiButton wide={wide} busy={gate.busy} onPress={() => gate.request('workout')} />
        {gate.notice ? <Notice message={gate.notice} /> : null}
        <CoachingDisclaimerModal
          visible={gate.visible}
          busy={gate.busy}
          onCancel={gate.cancel}
          onAccept={() => void gate.accept()}
        />
        <PaceUpdateNotice />
        <StartBlocked reason={blocked} />
        {unreadable > 0 ? (
          <Notice
            tone="warning"
            message={`${unreadable} saved ${unreadable === 1 ? 'workout' : 'workouts'} can’t be opened in this version of the app. Nothing was deleted.`}
          />
        ) : null}

        <Text variant="titleSmall" style={{ color: theme.colors.secondary }}>
          Built-in
        </Text>
        <View style={styles.list}>
          {BUILT_IN_WORKOUTS.map(({ workout }) => (
            <WorkoutCard
              key={workout.id}
              workout={workout}
              wide={wide}
              canStart={blocked == null}
              onStart={() => start(workout)}
            />
          ))}
        </View>
        <Text variant="bodySmall" style={[styles.hint, { color: theme.colors.onSurfaceVariant }]}>
          Tap a built-in workout to save a copy you can edit. The original stays here.
        </Text>

        {workouts.length > 0 ? (
          <>
            <Text variant="titleSmall" style={{ color: theme.colors.secondary }}>
              Saved
            </Text>
            <View style={styles.list}>
              {workouts.map((workout) => (
                <WorkoutCard
                  key={workout.id}
                  workout={workout}
                  wide={wide}
                  canStart={blocked == null}
                  onStart={() => start(workout)}
                />
              ))}
            </View>
            <Text
              variant="bodySmall"
              style={[styles.hint, { color: theme.colors.onSurfaceVariant }]}>
              Tap a workout to edit it. Tap the green button to start it.
            </Text>
          </>
        ) : hydrated ? (
          <Text variant="bodyLarge" style={styles.hint}>
            No saved workouts yet. Tap New workout to build one from steps and repeats.
          </Text>
        ) : null}
      </View>
    </ScreenPanel>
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
  const userId = currentUserId();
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
      style={wide ? styles.newButtonWide : null}
      disabled={busy}
      onPress={onPress}>
      Create workout with AI
    </Button>
  );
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
  workout,
  wide,
  canStart,
  onStart,
}: {
  workout: StructuredWorkout;
  wide: boolean;
  canStart: boolean;
  onStart: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={[
        styles.card,
        wide ? styles.cardWide : null,
        { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
      ]}>
      <TouchableRipple
        style={styles.cardText}
        accessibilityRole="button"
        accessibilityLabel={`Edit ${workout.name}`}
        onPress={() => router.push({ pathname: '/workouts/edit', params: { id: workout.id } })}>
        <View style={styles.cardTextInner}>
          <Text variant="titleMedium" style={styles.name}>
            {workout.name}
          </Text>
          <Text variant="bodyMedium" numberOfLines={2}>
            {workoutDescription(workout)}
          </Text>
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {totalsLabel(workout)}
          </Text>
        </View>
      </TouchableRipple>
      <IconButton
        icon="play"
        mode="contained"
        size={28}
        containerColor={theme.colors.tertiary}
        iconColor={theme.colors.onTertiary}
        disabled={!canStart}
        accessibilityLabel={`Start ${workout.name}`}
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
    paddingHorizontal: space.sm,
  },
  newButton: { minHeight: 48 },
  newButtonWide: { alignSelf: 'flex-start', minWidth: 240 },
  list: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  card: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    overflow: 'hidden',
    paddingRight: space.sm,
  },
  cardWide: { width: '49%' },
  cardText: { flex: 1 },
  cardTextInner: { paddingVertical: space.md, paddingHorizontal: space.lg, gap: 2 },
  name: { fontWeight: '700' },
  hint: { textAlign: 'center', paddingVertical: space.lg },
});
