import { router } from 'expo-router';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { Button } from 'react-native-paper';
import { Notice } from '@/src/components/Notice';
import { LibraryWorkoutCard } from '@/src/components/workouts/WorkoutCard';
import { BUILT_IN_WORKOUTS, convertAiDraft, workoutMatchesDraft } from '@paddleerg/shared';
import { useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import { space } from '@/src/theme';
import { totalsLabel, workoutDescription } from '@/src/workouts/core/labels';
import { FREE_PADDLE_NAME } from '@/src/workouts/freePaddle';
import { useStartWorkout } from '@/src/workouts/useStartWorkout';

const TWO_COLUMN_BREAKPOINT = 900;

/** Built-in and saved workouts. Distance and stroke workouts need an erg to start. */
export function WorkoutsLibrary() {
  const { width } = useWindowDimensions();
  const wide = width >= TWO_COLUMN_BREAKPOINT;
  const workouts = useWorkoutLibraryStore((s) => s.workouts);
  const unreadable = useWorkoutLibraryStore((s) => s.unreadable.length);
  const { sessionBlocked, blockFor, noticeFor, start, startFreePaddle } = useStartWorkout();
  const freeBlock = blockFor(null);

  return (
    <View style={styles.column}>
      <Button
        mode="contained"
        icon="plus"
        contentStyle={styles.newButton}
        style={wide ? styles.newButtonWide : styles.newButtonFull}
        onPress={() => router.push('/workouts/edit')}>
        New workout
      </Button>
      <PaceUpdateNotice />
      {sessionBlocked ? (
        <Notice message="Finish the current workout before starting another." />
      ) : null}
      {unreadable > 0 ? (
        <Notice
          tone="warning"
          message={`${unreadable} saved ${unreadable === 1 ? 'workout' : 'workouts'} can’t be opened in this version of the app. Nothing was deleted.`}
        />
      ) : null}

      <View style={styles.list}>
        <LibraryWorkoutCard
          name={FREE_PADDLE_NAME}
          lines={['Just start paddling', 'No steps or targets']}
          wide={wide}
          canStart={freeBlock == null}
          notice={noticeFor(null)}
          onStart={startFreePaddle}
        />
        {BUILT_IN_WORKOUTS.map(({ workout }) => (
          <LibraryWorkoutCard
            key={workout.id}
            name={workout.name}
            lines={[workoutDescription(workout), totalsLabel(workout)]}
            wide={wide}
            canStart={blockFor(workout) == null}
            notice={noticeFor(workout)}
            onStart={() => start(workout)}
            onOpen={() => router.push({ pathname: '/workouts/edit', params: { id: workout.id } })}
          />
        ))}
        {workouts.map((workout) => (
          <LibraryWorkoutCard
            key={workout.id}
            name={workout.name}
            lines={[workoutDescription(workout), totalsLabel(workout)]}
            wide={wide}
            canStart={blockFor(workout) == null}
            notice={noticeFor(workout)}
            onStart={() => start(workout)}
            onOpen={() => router.push({ pathname: '/workouts/edit', params: { id: workout.id } })}
          />
        ))}
      </View>
    </View>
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
});
