import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Text, useTheme } from 'react-native-paper';
import { accountApi } from '@/src/account/api';
import { usePlanFollow } from '@/src/account/planFollow';
import { currentDetails, saveSession } from '@/src/account/session';
import { currentUserId } from '@/src/store/authStore';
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

export default function LiveWorkoutScreen() {
  const theme = useTheme();
  const leadIn = useWorkoutStore((s) => s.leadIn);
  const phase = useWorkoutStore((s) => s.phase);
  const metrics = useWorkoutStore((s) => s.metrics);
  const error = useWorkoutStore((s) => s.error);
  const clearError = useWorkoutStore((s) => s.clearError);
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

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: theme.colors.background }]}
      edges={['top', 'left', 'right', 'bottom']}>
      <View style={styles.shell}>
        {error ? <Notice tone="error" message={error} onDismiss={clearError} /> : null}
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
        {paused ? (
          <View style={styles.paused}>
            <Button
              mode="contained"
              contentStyle={styles.pause}
              accessibilityLabel="Resume"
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
        {phase === 'finished' ? (
          <Text style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center' }}>
            {saving ? 'Saving workout…' : 'Workout finished.'}
          </Text>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  shell: {
    flex: 1,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.md,
    gap: space.md,
  },
  pause: { minHeight: 52 },
  paused: { gap: space.sm },
});
