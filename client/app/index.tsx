import { useEffect, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { IconButton, Text, useTheme } from 'react-native-paper';
import { ConnectButton } from '@/src/components/ConnectButton';
import { DiscardWorkoutModal } from '@/src/components/DiscardWorkoutModal';
import { MetricGrid } from '@/src/components/MetricGrid';
import { Notice } from '@/src/components/Notice';
import { WorkoutSummary } from '@/src/components/WorkoutSummary';
import { WorkoutTypeSelect } from '@/src/components/WorkoutTypeSelect';
import { shareSavedWorkout, shouldShareOnSave } from '@/src/store/saveShare';
import { useSharePreferenceStore } from '@/src/store/sharePreferenceStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { space } from '@/src/theme';

/** Below this width, brand and actions stack on separate rows. */
const HEADER_STACK_BREAKPOINT = 560;

export default function WorkoutScreen() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const stackHeader = width < HEADER_STACK_BREAKPOINT;
  const connection = useWorkoutStore((s) => s.connection);
  const hrConnection = useWorkoutStore((s) => s.hrConnection);
  const error = useWorkoutStore((s) => s.error);
  const clearError = useWorkoutStore((s) => s.clearError);
  const metrics = useWorkoutStore((s) => s.metrics);
  const phase = useWorkoutStore((s) => s.phase);
  const lastSavedSummary = useWorkoutStore((s) => s.lastSavedSummary);
  const sessionSaved = useWorkoutStore((s) => s.sessionSaved);
  const startWorkout = useWorkoutStore((s) => s.startWorkout);
  const pauseWorkout = useWorkoutStore((s) => s.pauseWorkout);
  const resumeWorkout = useWorkoutStore((s) => s.resumeWorkout);
  const finishWorkout = useWorkoutStore((s) => s.finishWorkout);
  const saveWorkout = useWorkoutStore((s) => s.saveWorkout);
  const discardWorkout = useWorkoutStore((s) => s.discardWorkout);
  const closeSavedSummary = useWorkoutStore((s) => s.closeSavedSummary);
  const workoutActive = phase === 'active';
  const workoutPaused = phase === 'paused';
  const workoutFinished = phase === 'finished';
  const workoutInProgress = workoutActive || workoutPaused;
  const [discardOpen, setDiscardOpen] = useState(false);

  const hydrate = useStravaStore((s) => s.hydrate);
  const sportType = useStravaStore((s) => s.sportType);
  const shareWorkout = useStravaStore((s) => s.shareWorkout);
  const clearShareStatus = useStravaStore((s) => s.clearStatus);
  const beginAutoReconnect = useWorkoutStore((s) => s.beginAutoReconnect);

  const connected = connection === 'connected';
  const reconnecting = connection === 'reconnecting';
  const hrConnected = hrConnection === 'connected';
  const hrReconnecting = hrConnection === 'reconnecting';
  const canResume = connected && !sessionSaved && (workoutPaused || workoutFinished);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    beginAutoReconnect();
  }, [beginAutoReconnect]);

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: theme.colors.background }]}
      edges={['top', 'left', 'right', 'bottom']}>
      <View style={styles.shell}>
        <View style={[styles.header, stackHeader && styles.headerStacked]}>
          <View style={[styles.headerLeft, stackHeader && styles.headerLeftStacked]}>
            <View style={styles.brandRow}>
              <IconButton
                icon="kayaking"
                size={26}
                iconColor={theme.colors.onBackground}
                style={styles.brandIcon}
              />
              <Text
                variant="headlineSmall"
                style={[styles.brand, { color: theme.colors.onBackground }]}>
                paddleerg
              </Text>
            </View>
          </View>

          <View style={[styles.headerActions, stackHeader && styles.headerActionsStacked]}>
            {connected ? <WorkoutTypeSelect /> : null}
            {canResume ? (
              <IconButton
                icon="play"
                mode="contained"
                containerColor={theme.colors.tertiary}
                iconColor={theme.colors.onTertiary}
                accessibilityLabel="Resume workout"
                onPress={resumeWorkout}
              />
            ) : null}
            {connected && !workoutInProgress && !workoutFinished ? (
              <IconButton
                icon="play"
                mode="contained"
                containerColor={theme.colors.tertiary}
                iconColor={theme.colors.onTertiary}
                accessibilityLabel="Start workout"
                onPress={startWorkout}
              />
            ) : null}
            {workoutActive ? (
              <IconButton
                icon="pause"
                mode="contained"
                containerColor={theme.colors.secondary}
                iconColor={theme.colors.onSecondary}
                accessibilityLabel="Pause workout"
                onPress={pauseWorkout}
              />
            ) : null}
            {workoutPaused ? (
              <IconButton
                icon="flag-checkered"
                mode="contained"
                containerColor={theme.colors.primary}
                iconColor={theme.colors.onPrimary}
                accessibilityLabel="Finish workout"
                onPress={finishWorkout}
              />
            ) : null}
            {!connected ? (
              <ConnectButton
                kind="erg"
                label={reconnecting ? 'Choose ERG' : 'Connect ERG'}
              />
            ) : null}
            {!hrConnected ? (
              <ConnectButton
                kind="hr"
                label={hrReconnecting ? 'Choose HR' : 'Connect HR'}
              />
            ) : null}
            <IconButton
              icon="cog-outline"
              mode="contained-tonal"
              iconColor={theme.colors.onSurface}
              accessibilityLabel="Settings"
              onPress={() => router.push('/settings')}
            />
          </View>
        </View>

        {error ? <Notice tone="error" message={error} onDismiss={clearError} /> : null}

        <View style={styles.board}>
          <MetricGrid metrics={metrics} />
        </View>

        {workoutFinished && lastSavedSummary ? (
          <WorkoutSummary
            workout={lastSavedSummary}
            saved={sessionSaved}
            canResume={canResume}
            onSave={() => {
              clearShareStatus();
              saveWorkout();
              const saved = useWorkoutStore.getState();
              const shareOnSave = useSharePreferenceStore.getState().shareOnSave;
              if (
                shouldShareOnSave(saved.sessionSaved, shareOnSave) &&
                saved.lastSavedSummary
              ) {
                void shareSavedWorkout(saved.lastSavedSummary, sportType, shareWorkout).catch(
                  () => {}
                );
              }
            }}
            onDiscard={() => setDiscardOpen(true)}
            onResume={resumeWorkout}
            onDone={() => {
              clearShareStatus();
              closeSavedSummary();
            }}
          />
        ) : null}

        <DiscardWorkoutModal
          visible={discardOpen}
          onCancel={() => setDiscardOpen(false)}
          onConfirm={() => {
            setDiscardOpen(false);
            clearShareStatus();
            discardWorkout();
          }}
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  shell: {
    flex: 1,
    width: '100%',
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    paddingBottom: space.md,
    gap: space.md,
    minHeight: 0,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    minHeight: 48,
    flexShrink: 0,
  },
  headerStacked: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: space.sm,
  },
  headerLeft: { flex: 1, minWidth: 0 },
  headerLeftStacked: { flex: 0, width: '100%' },
  brandRow: { flexDirection: 'row', alignItems: 'center', marginLeft: -8 },
  brandIcon: { margin: 0 },
  brand: { fontWeight: '800', letterSpacing: -0.4 },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: space.xs,
  },
  headerActionsStacked: {
    width: '100%',
    flexShrink: 1,
    flexWrap: 'wrap',
    justifyContent: 'flex-start',
  },
  board: { flex: 1, minHeight: 0 },
});
