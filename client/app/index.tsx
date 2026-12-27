import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { IconButton, Text, useTheme } from 'react-native-paper';
import { useAccountStore } from '@/src/account/accountStore';
import { currentDetails, saveSession } from '@/src/account/session';
import { BandNotice } from '@/src/components/BandNotice';
import { ConnectButton } from '@/src/components/ConnectButton';
import { DiscardWorkoutModal } from '@/src/components/DiscardWorkoutModal';
import { ImportNotice } from '@/src/components/ImportNotice';
import { MetricGrid } from '@/src/components/MetricGrid';
import { Notice } from '@/src/components/Notice';
import { WorkoutSummary } from '@/src/components/WorkoutSummary';
import { CoachScreen, useCoachVisible } from '@/src/components/workouts/CoachScreen';
import { WorkoutTypeSelect } from '@/src/components/WorkoutTypeSelect';
import {
  getAwaitingShareAfterConnect,
  setAwaitingShareAfterConnect,
  shareSavedWorkout,
  shouldShareOnSave,
} from '@/src/store/saveShare';
import { useSharePreferenceStore } from '@/src/store/sharePreferenceStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useDeviceStorageStore, useWorkoutStore } from '@/src/store/workoutStore';
import { space } from '@/src/theme';
import { useSafetyGate } from '@/src/safety/gate';
import { primeCues } from '@/src/workouts/cues';
import { useWorkoutEffects } from '@/src/workouts/useWorkoutEffects';

/** Below this width, brand and actions stack on separate rows. */
const HEADER_STACK_BREAKPOINT = 560;
/**
 * Window heights below which the finished-workout summary squeezes tile values smaller than their
 * labels. Measured with six tiles: three columns from 900 wide, two columns and one more row below.
 */
const SUMMARY_WITH_TILES_MIN_HEIGHT = { threeColumns: 860, twoColumns: 960 };

export default function WorkoutScreen() {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const stackHeader = width < HEADER_STACK_BREAKPOINT;
  const coachVisible = useCoachVisible();
  const leadIn = useWorkoutStore((s) => s.leadIn);
  useWorkoutEffects();
  const connection = useWorkoutStore((s) => s.connection);
  const hrConnection = useWorkoutStore((s) => s.hrConnection);
  const error = useWorkoutStore((s) => s.error);
  const clearError = useWorkoutStore((s) => s.clearError);
  const metrics = useWorkoutStore((s) => s.metrics);
  const phase = useWorkoutStore((s) => s.phase);
  const lastSavedSummary = useWorkoutStore((s) => s.lastSavedSummary);
  const sessionStartedAt = useWorkoutStore((s) => s.recording?.startedAt);
  const sessionSaved = useWorkoutStore((s) => s.sessionSaved);
  const startSession = useWorkoutStore((s) => s.startWorkout);
  const startWorkout = () => {
    void useSafetyGate.getState().requestStart(() => {
      primeCues();
      startSession();
    });
  };
  const pauseWorkout = useWorkoutStore((s) => s.pauseWorkout);
  const resumeSession = useWorkoutStore((s) => s.resumeWorkout);
  const resumeWorkout = () => {
    primeCues();
    resumeSession();
  };
  const finishWorkout = useWorkoutStore((s) => s.finishWorkout);
  const savedTo = useWorkoutStore((s) => s.savedTo);
  const storageFailing = useDeviceStorageStore((s) => s.failing);
  const accountsLive = useAccountStore((s) => s.live);
  const [saving, setSaving] = useState(false);
  const discardWorkout = useWorkoutStore((s) => s.discardWorkout);
  const closeSavedSummary = useWorkoutStore((s) => s.closeSavedSummary);
  const workoutActive = phase === 'active';
  const workoutPaused = phase === 'paused';
  const workoutFinished = phase === 'finished';
  const workoutInProgress = workoutActive || workoutPaused;
  const { threeColumns, twoColumns } = SUMMARY_WITH_TILES_MIN_HEIGHT;
  const summaryOnly =
    workoutFinished && (stackHeader || height < (width < 900 ? twoColumns : threeColumns));
  const [discardOpen, setDiscardOpen] = useState(false);

  const hydrate = useStravaStore((s) => s.hydrate);
  const stravaConnected = useStravaStore((s) => s.serverConnected || Boolean(s.tokens));
  const sportType = useStravaStore((s) => s.sportType);
  const shareWorkout = useStravaStore((s) => s.shareWorkout);
  const clearShareStatus = useStravaStore((s) => s.clearStatus);
  const shareOnSave = useSharePreferenceStore((s) => s.shareOnSave);
  const pendingShareAfterConnect = useRef(false);
  const [awaitingShareReady, setAwaitingShareReady] = useState(false);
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
    void getAwaitingShareAfterConnect().then((awaiting) => {
      pendingShareAfterConnect.current = awaiting;
      setAwaitingShareReady(true);
    });
  }, []);

  useEffect(() => {
    beginAutoReconnect();
  }, [beginAutoReconnect]);

  const uploadSavedWorkout = () => {
    const saved = useWorkoutStore.getState();
    if (!saved.sessionSaved || !saved.lastSavedSummary) return;
    if (!useSharePreferenceStore.getState().shareOnSave) return;
    const connectedToStrava =
      useStravaStore.getState().serverConnected || Boolean(useStravaStore.getState().tokens);
    pendingShareAfterConnect.current = !connectedToStrava;
    void setAwaitingShareAfterConnect(!connectedToStrava);
    const workout = saved.lastSavedSummary;
    // The sport menu stays usable after Save, so share what was saved.
    const savedSport = 'sportType' in workout ? workout.sportType : null;
    void shareSavedWorkout(workout, savedSport ?? sportType, shareWorkout)
      .then(() => {
        pendingShareAfterConnect.current = false;
        void setAwaitingShareAfterConnect(false);
      })
      .catch(() => {
        const stillDisconnected = !(
          useStravaStore.getState().serverConnected || useStravaStore.getState().tokens
        );
        pendingShareAfterConnect.current = stillDisconnected;
        void setAwaitingShareAfterConnect(stillDisconnected);
      });
  };

  useEffect(() => {
    if (!awaitingShareReady || !stravaConnected || !sessionSaved || !shareOnSave) return;
    if (!pendingShareAfterConnect.current) return;
    pendingShareAfterConnect.current = false;
    void setAwaitingShareAfterConnect(false);
    uploadSavedWorkout();
    // Upload helpers read the latest stores; this effect only starts the post-connect share.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingShareReady, stravaConnected, sessionSaved, shareOnSave]);

  const save = async (effortRating: number | null) => {
    clearShareStatus();
    setSaving(true);
    await saveSession(currentDetails(sportType, effortRating));
    setSaving(false);
    const { sessionSaved: done } = useWorkoutStore.getState();
    if (shouldShareOnSave(done, useSharePreferenceStore.getState().shareOnSave)) {
      uploadSavedWorkout();
    }
  };

  const showLibrary = phase === 'idle' && !leadIn;
  const showWorkoutGroup =
    connected || showLibrary || canResume || workoutActive || workoutPaused;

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
            {showWorkoutGroup ? (
              <View
                accessibilityLabel="Workout"
                style={[styles.headerGroup, stackHeader && styles.headerGroupStacked]}>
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
                {connected && !workoutInProgress && !workoutFinished && !leadIn ? (
                  <IconButton
                    icon="play"
                    mode="contained"
                    containerColor={theme.colors.tertiary}
                    iconColor={theme.colors.onTertiary}
                    accessibilityLabel="Start workout"
                    onPress={startWorkout}
                  />
                ) : null}
                {showLibrary ? (
                  <>
                    {accountsLive ? (
                      <IconButton
                        icon="history"
                        mode="contained-tonal"
                        iconColor={theme.colors.onSurface}
                        accessibilityLabel="History"
                        onPress={() => router.push('/history')}
                      />
                    ) : null}
                    <IconButton
                      icon="flag-outline"
                      mode="contained-tonal"
                      iconColor={theme.colors.onSurface}
                      accessibilityLabel="Goals"
                      onPress={() => router.push('/goals')}
                    />
                    <IconButton
                      icon="format-list-bulleted"
                      mode="contained-tonal"
                      iconColor={theme.colors.onSurface}
                      accessibilityLabel="Workouts"
                      onPress={() => router.push('/workouts')}
                    />
                  </>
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
              </View>
            ) : null}
            <View
              accessibilityLabel="Devices and settings"
              style={[styles.headerGroup, stackHeader && styles.headerGroupStacked]}>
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
        </View>

        {error ? <Notice tone="error" message={error} onDismiss={clearError} /> : null}

        {storageFailing && !sessionSaved && phase !== 'idle' ? (
          <Notice
            tone="warning"
            message="This device is out of storage. Don’t reload or close this page before you save, or this workout is lost."
          />
        ) : null}

        {phase === 'idle' && !leadIn ? <ImportNotice /> : null}

        {((phase === 'idle' && !leadIn) || (workoutFinished && sessionSaved)) ? <BandNotice /> : null}

        {coachVisible ? <CoachScreen /> : null}

        {summaryOnly ? null : (
          <View style={styles.board}>
            <MetricGrid metrics={metrics} />
          </View>
        )}

        {workoutFinished && lastSavedSummary ? (
          <ScrollView style={styles.summary}>
            <WorkoutSummary
              workout={lastSavedSummary}
              startedAt={sessionStartedAt ?? lastSavedSummary.startedAt}
              saved={sessionSaved}
              savedTo={savedTo}
              saving={saving}
              canResume={canResume}
              onSave={(effortRating) => void save(effortRating)}
              onRetryShare={uploadSavedWorkout}
              onDiscard={() => setDiscardOpen(true)}
              onResume={resumeWorkout}
              onDone={() => {
                pendingShareAfterConnect.current = false;
                void setAwaitingShareAfterConnect(false);
                clearShareStatus();
                closeSavedSummary();
              }}
            />
          </ScrollView>
        ) : null}

        <DiscardWorkoutModal
          visible={discardOpen}
          onCancel={() => setDiscardOpen(false)}
          onConfirm={() => {
            setDiscardOpen(false);
            pendingShareAfterConnect.current = false;
            void setAwaitingShareAfterConnect(false);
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
    gap: space.md,
  },
  headerActionsStacked: {
    width: '100%',
    flexShrink: 1,
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: space.sm,
  },
  headerGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: space.xs,
  },
  headerGroupStacked: {
    width: '100%',
    flexShrink: 1,
    flexWrap: 'wrap',
    justifyContent: 'flex-start',
  },
  board: { flex: 1, minHeight: 0 },
  summary: { flexGrow: 0, flexShrink: 1 },
});
