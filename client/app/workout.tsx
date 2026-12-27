import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, IconButton, Text, useTheme } from 'react-native-paper';
import { currentDetails, saveSession } from '@/src/account/session';
import { BandNotice } from '@/src/components/BandNotice';
import { ConnectButton } from '@/src/components/ConnectButton';
import { DiscardWorkoutModal } from '@/src/components/DiscardWorkoutModal';
import { HistoryPanel } from '@/src/components/history/HistoryPanel';
import { ImportNotice } from '@/src/components/ImportNotice';
import { MetricGrid } from '@/src/components/MetricGrid';
import { Notice } from '@/src/components/Notice';
import { PrimaryTabs, type PrimaryTab } from '@/src/components/PrimaryTabs';
import { WorkoutSummary } from '@/src/components/WorkoutSummary';
import { CoachScreen, useCoachVisible } from '@/src/components/workouts/CoachScreen';
import { StartBlocked } from '@/src/components/workouts/StartBlocked';
import { WorkoutsLibrary } from '@/src/components/workouts/WorkoutsLibrary';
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
import {
  FREE_PADDLE_NAME,
  isWorkoutScreenTab,
  type WorkoutScreenTab,
} from '@/src/workouts/freePaddle';
import { useStartWorkout } from '@/src/workouts/useStartWorkout';

const HEADER_STACK_BREAKPOINT = 560;
const SUMMARY_WITH_TILES_MIN_HEIGHT = { threeColumns: 860, twoColumns: 960 };

const TABS: readonly PrimaryTab<WorkoutScreenTab>[] = [
  { key: 'workout', label: 'Workout', icon: 'kayaking' },
  { key: 'workouts', label: 'Workouts', icon: 'format-list-bulleted' },
  { key: 'history', label: 'History', icon: 'history' },
];

export default function WorkoutScreen() {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const stackHeader = width < HEADER_STACK_BREAKPOINT;
  const params = useLocalSearchParams<{ tab?: string }>();
  const tab: WorkoutScreenTab = isWorkoutScreenTab(params.tab) ? params.tab : 'workout';
  const coachVisible = useCoachVisible();
  const leadIn = useWorkoutStore((s) => s.leadIn);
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
  const { blocked } = useStartWorkout();
  const startFreePaddle = () => {
    if (blocked) return;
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
  const [saving, setSaving] = useState(false);
  const discardWorkout = useWorkoutStore((s) => s.discardWorkout);
  const closeSavedSummary = useWorkoutStore((s) => s.closeSavedSummary);
  const workoutActive = phase === 'active';
  const workoutPaused = phase === 'paused';
  const workoutFinished = phase === 'finished';
  const { threeColumns, twoColumns } = SUMMARY_WITH_TILES_MIN_HEIGHT;
  const summaryOnly =
    workoutFinished && (stackHeader || height < (width < 900 ? twoColumns : threeColumns));
  const [discardOpen, setDiscardOpen] = useState(false);

  const stravaConnected = useStravaStore((s) => s.serverConnected || Boolean(s.tokens));
  const sportType = useStravaStore((s) => s.sportType);
  const shareWorkout = useStravaStore((s) => s.shareWorkout);
  const clearShareStatus = useStravaStore((s) => s.clearStatus);
  const shareOnSave = useSharePreferenceStore((s) => s.shareOnSave);
  const pendingShareAfterConnect = useRef(false);
  const [awaitingShareReady, setAwaitingShareReady] = useState(false);

  const connected = connection === 'connected';
  const reconnecting = connection === 'reconnecting';
  const hrConnected = hrConnection === 'connected';
  const hrReconnecting = hrConnection === 'reconnecting';
  const canResume = connected && !sessionSaved && (workoutPaused || workoutFinished);
  const idle = phase === 'idle' && !leadIn;

  useEffect(() => {
    void getAwaitingShareAfterConnect().then((awaiting) => {
      pendingShareAfterConnect.current = awaiting;
      setAwaitingShareReady(true);
    });
  }, []);

  const uploadSavedWorkout = () => {
    const saved = useWorkoutStore.getState();
    if (!saved.sessionSaved || !saved.lastSavedSummary) return;
    if (!useSharePreferenceStore.getState().shareOnSave) return;
    const connectedToStrava =
      useStravaStore.getState().serverConnected || Boolean(useStravaStore.getState().tokens);
    pendingShareAfterConnect.current = !connectedToStrava;
    void setAwaitingShareAfterConnect(!connectedToStrava);
    const workout = saved.lastSavedSummary;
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

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  const showWorkoutTab = tab === 'workout';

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
            {showWorkoutTab ? (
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
              <IconButton
                icon="close"
                mode="contained-tonal"
                iconColor={theme.colors.onSurface}
                accessibilityLabel="Close workout"
                onPress={close}
              />
            </View>
          </View>
        </View>

        <PrimaryTabs
          tabs={TABS}
          value={tab}
          onChange={(next) => router.setParams({ tab: next })}
        />

        {error ? <Notice tone="error" message={error} onDismiss={clearError} /> : null}

        {storageFailing && !sessionSaved && phase !== 'idle' ? (
          <Notice
            tone="warning"
            message="This device is out of storage. Don’t reload or close this page before you save, or this workout is lost."
          />
        ) : null}

        {showWorkoutTab && idle ? <ImportNotice /> : null}

        {showWorkoutTab && (idle || (workoutFinished && sessionSaved)) ? <BandNotice /> : null}

        {showWorkoutTab && coachVisible ? <CoachScreen /> : null}

        {tab === 'workouts' ? (
          <ScrollView contentContainerStyle={styles.tabScroll} keyboardShouldPersistTaps="handled">
            <WorkoutsLibrary />
          </ScrollView>
        ) : null}

        {tab === 'history' ? (
          <ScrollView contentContainerStyle={styles.tabScroll} keyboardShouldPersistTaps="handled">
            <HistoryPanel />
          </ScrollView>
        ) : null}

        {showWorkoutTab && idle ? (
          <View style={styles.defaultWorkout}>
            <Text variant="titleLarge" style={{ color: theme.colors.onBackground }}>
              {FREE_PADDLE_NAME}
            </Text>
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
              Just start paddling. No steps or targets.
            </Text>
            <StartBlocked reason={blocked} />
            <Button
              mode="contained"
              icon="play"
              buttonColor={theme.colors.tertiary}
              textColor={theme.colors.onTertiary}
              disabled={blocked != null}
              accessibilityLabel={`Start ${FREE_PADDLE_NAME}`}
              onPress={startFreePaddle}>
              Start {FREE_PADDLE_NAME}
            </Button>
          </View>
        ) : null}

        {showWorkoutTab && !summaryOnly ? (
          <View style={styles.board}>
            <MetricGrid metrics={metrics} />
          </View>
        ) : null}

        {showWorkoutTab && workoutFinished && lastSavedSummary ? (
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
  tabScroll: { paddingBottom: 48, paddingTop: space.sm },
  defaultWorkout: { gap: space.sm, flexShrink: 0 },
  board: { flex: 1, minHeight: 0 },
  summary: { flexGrow: 0, flexShrink: 1 },
});
