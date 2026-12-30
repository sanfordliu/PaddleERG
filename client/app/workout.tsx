import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Text, useTheme } from 'react-native-paper';
import { accountApi } from '@/src/account/api';
import { usePlanFollow } from '@/src/account/planFollow';
import { currentDetails, saveSession } from '@/src/account/session';
import { currentUserId } from '@/src/store/authStore';
import { ConnectButton } from '@/src/components/ConnectButton';
import { LiveMetricGrid } from '@/src/components/LiveMetricGrid';
import { LiveCoaching } from '@/src/components/workouts/LiveCoaching';
import { Notice } from '@/src/components/Notice';
import { formatDuration } from '@/src/metrics/catalog';
import {
  shareSavedWorkout,
  shouldShareOnSave,
} from '@/src/store/saveShare';
import { useSharePreferenceStore } from '@/src/store/sharePreferenceStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useDeviceStorageStore, useWorkoutStore } from '@/src/store/workoutStore';
import { space } from '@/src/theme';
import { setFinishNotice } from '@/src/workouts/finishNotice';
import { FREE_PADDLE_NAME } from '@/src/workouts/freePaddle';
import { primeCues } from '@/src/workouts/cues';
import {
  canResumeWorkout,
  showErgReconnect,
  showHrReconnect,
  workoutSessionOpen,
} from '@/src/workouts/deviceReconnect';
import { workoutNeedsErg } from '@/src/workouts/startRequirement';

export default function LiveWorkoutScreen() {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const portraitPad = width >= 700 && width < height;
  const leadIn = useWorkoutStore((s) => s.leadIn);
  const phase = useWorkoutStore((s) => s.phase);
  const metrics = useWorkoutStore((s) => s.metrics);
  const error = useWorkoutStore((s) => s.error);
  const clearError = useWorkoutStore((s) => s.clearError);
  const hrError = useWorkoutStore((s) => s.hrError);
  const clearHrError = useWorkoutStore((s) => s.clearHrError);
  const connection = useWorkoutStore((s) => s.connection);
  const hrConnection = useWorkoutStore((s) => s.hrConnection);
  const hrDevice = useWorkoutStore((s) => s.hrDevice);
  const pauseWorkout = useWorkoutStore((s) => s.pauseWorkout);
  const resumeSession = useWorkoutStore((s) => s.resumeWorkout);
  const finishWorkout = useWorkoutStore((s) => s.finishWorkout);
  const closeSavedSummary = useWorkoutStore((s) => s.closeSavedSummary);
  const intervalRun = useWorkoutStore((s) => s.intervalRun);
  const storageFailing = useDeviceStorageStore((s) => s.failing);
  const sportType = useStravaStore((s) => s.sportType);
  const shareWorkout = useStravaStore((s) => s.shareWorkout);
  const [saving, setSaving] = useState(false);
  const finishing = useRef(false);

  const resumeWorkout = () => {
    primeCues();
    resumeSession();
  };

  const leaveLive = () => {
    if (router.canDismiss()) router.dismissTo('/');
    else router.replace('/');
  };

  useEffect(() => {
    if (phase === 'idle' && !leadIn) leaveLive();
  }, [phase, leadIn]);

  useEffect(() => {
    if (phase !== 'finished' || finishing.current) return;
    finishing.current = true;
    setSaving(true);
    void (async () => {
      await saveSession(currentDetails(sportType, null));
      const saved = useWorkoutStore.getState();
      if (!saved.sessionSaved || !saved.lastSavedSummary) {
        finishing.current = false;
        setSaving(false);
        return;
      }
      const summary = saved.lastSavedSummary;
      const plannedId = usePlanFollow.getState().sessionId;
      const userId = currentUserId();
      if (plannedId && userId) {
        try {
          await accountApi.advancePlan(userId, plannedId);
        } catch {
          // Home reloads the plan. A missed advance can be retried by finishing again only if still next.
        }
        usePlanFollow.getState().setSessionId(null);
      }
      const name =
        ('structured' in summary && summary.structured?.workout.name) ||
        intervalRun?.workout.name ||
        FREE_PADDLE_NAME;
      const elapsed = formatDuration(summary.metrics.elapsedSeconds);
      const meters =
        summary.metrics.distanceMeters == null
          ? null
          : `${Math.round(summary.metrics.distanceMeters).toLocaleString('en-US')} m`;
      setFinishNotice(
        meters ? `${name} finished. ${elapsed} · ${meters}` : `${name} finished. ${elapsed}`
      );
      if (shouldShareOnSave(true, useSharePreferenceStore.getState().shareOnSave)) {
        const connected =
          useStravaStore.getState().serverConnected || Boolean(useStravaStore.getState().tokens);
        if (connected) {
          const savedSport = 'sportType' in summary ? summary.sportType : null;
          void shareSavedWorkout(summary, savedSport ?? sportType, shareWorkout).catch(() => {});
        }
      }
      closeSavedSummary();
      setSaving(false);
      leaveLive();
    })();
  }, [phase, sportType, intervalRun, shareWorkout, closeSavedSummary]);

  const paused = phase === 'paused';
  const active = phase === 'active' || leadIn != null;
  const sessionOpen = workoutSessionOpen(phase, leadIn != null);
  const ergReconnect = showErgReconnect(connection, sessionOpen);
  const hrReconnect = showHrReconnect(hrConnection, hrDevice, sessionOpen);
  const resumeAllowed = canResumeWorkout(
    connection,
    workoutNeedsErg(intervalRun?.workout ?? null)
  );

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: theme.colors.background }]}
      edges={['top', 'left', 'right', 'bottom']}>
      <View style={[styles.shell, portraitPad && styles.shellPad]}>
        {error ? <Notice tone="error" message={error} onDismiss={clearError} /> : null}
        {hrError ? <Notice tone="warning" message={hrError} onDismiss={clearHrError} /> : null}
        {ergReconnect || hrReconnect ? (
          <View style={styles.reconnect}>
            {ergReconnect ? (
              <ConnectButton
                kind="erg"
                label={connection === 'reconnecting' ? 'Choose ERG' : 'Connect ERG'}
              />
            ) : null}
            {hrReconnect ? (
              <ConnectButton
                kind="hr"
                label={hrConnection === 'reconnecting' ? 'Choose HR' : 'Connect HR'}
              />
            ) : null}
          </View>
        ) : null}
        {storageFailing && phase !== 'idle' ? (
          <Notice
            tone="warning"
            message="This device is out of storage. Don’t reload or close this page before the workout is saved, or this workout is lost."
          />
        ) : null}
        {leadIn ? (
          <Text variant="headlineMedium" style={{ color: theme.colors.onBackground }}>
            {leadIn.secondsLeft}
          </Text>
        ) : null}
        <LiveCoaching />
        <LiveMetricGrid metrics={metrics} />
        {active && !leadIn ? (
          <Button
            mode="contained"
            contentStyle={styles.pause}
            accessibilityLabel="Pause"
            onPress={pauseWorkout}>
            Pause
          </Button>
        ) : null}
        {paused ? <View style={styles.pauseSlot} /> : null}
        {phase === 'finished' ? (
          <Text style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center' }}>
            {saving ? 'Saving workout…' : 'Workout finished.'}
          </Text>
        ) : null}
        {paused ? (
          <View
            style={[
              styles.drawer,
              {
                backgroundColor: theme.colors.background,
                borderTopColor: theme.colors.outlineVariant,
              },
            ]}>
            <Button
              mode="contained"
              contentStyle={styles.pause}
              accessibilityLabel="Resume"
              disabled={!resumeAllowed}
              onPress={resumeWorkout}>
              Resume
            </Button>
            <Button
              mode="contained-tonal"
              contentStyle={styles.pause}
              accessibilityLabel="Finish"
              disabled={saving}
              onPress={finishWorkout}>
              Finish
            </Button>
          </View>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  shell: {
    flex: 1,
    position: 'relative',
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.md,
    gap: space.md,
  },
  shellPad: { paddingHorizontal: space.xl, paddingTop: space.lg },
  pause: { minHeight: 52 },
  pauseSlot: { minHeight: 52 },
  drawer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 2,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.md,
    gap: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  reconnect: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});
