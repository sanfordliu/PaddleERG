import { useEffect, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { ActivityIndicator, Button, Text, useTheme } from 'react-native-paper';
import { accountApi, type AccountErrorKind } from '@/src/account/api';
import { dateLabel, mainFigures, moreFigures, sportLabel } from '@/src/account/format';
import { toAccountError, useHistoryStore } from '@/src/account/historyStore';
import { deletePending, readPending, usePendingStore } from '@/src/account/pendingStore';
import { toUpload } from '@/src/account/record';
import type { AccountWorkout, WorkoutDetail } from '@/src/account/types';
import { StepResults } from '@/src/components/history/StepResults';
import { Notice } from '@/src/components/Notice';
import { PendingNotice } from '@/src/components/SaveStatusNotice';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { ConfirmModal } from '@/src/components/workouts/ConfirmModal';
import { useAuthStore } from '@/src/store/authStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import { space } from '@/src/theme';

const TABLE_BREAKPOINT = 900;

type Shown = Pick<AccountWorkout, 'summary' | 'effortRating'> & { detail: WorkoutDetail | null };

const LOAD_ERRORS: Partial<Record<AccountErrorKind, string>> = {
  offline: 'You’re offline. Connect to see this workout.',
  'not-found': 'This workout is not in your account. It may have been deleted.',
  signin: 'Sign in to see this workout.',
};

export default function WorkoutDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const theme = useTheme();
  const wide = useWindowDimensions().width >= TABLE_BREAKPOINT;
  const signedOut = useAuthStore((s) => s.tokensLoaded && !s.tokens);
  const user = useHistoryStore((s) => s.user);
  const remove = useHistoryStore((s) => s.remove);
  const loaded = usePendingStore((s) => s.loaded);
  const pending = usePendingStore((s) =>
    s.pending.find((p) => p.id === id && p.owner !== null && p.owner === user)
  );
  const isPending = !!pending;
  const [workout, setWorkout] = useState<{ user: string; shown: Shown } | null>(null);
  const [problem, setProblem] = useState<{ kind: AccountErrorKind; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    if (!user || !loaded) return;
    let stale = false;
    const read = async (): Promise<Shown> => {
      const local = isPending ? await readPending(id) : null;
      return local ? toUpload(local) : accountApi.get(user, id);
    };
    read().then(
      (shown) => {
        if (!stale) setWorkout({ user, shown });
      },
      (e: unknown) => {
        const { kind, message } = toAccountError(e);
        if (!stale) setProblem({ kind, message });
      }
    );
    return () => {
      stale = true;
    };
  }, [id, user, loaded, isPending, attempt]);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/history');
  };

  const confirmDelete = async () => {
    setConfirming(false);
    setDeleting(true);
    setDeleteError(null);
    try {
      if (isPending) await deletePending(id);
      else await remove(id);
      useTrainingStore.getState().removeWorkouts([id], user);
      close();
    } catch (e) {
      const { kind, message } = toAccountError(e);
      setDeleteError(
        kind === 'offline'
          ? 'The workout was not deleted, because you’re offline.'
          : `The workout was not deleted. ${message}`
      );
      setDeleting(false);
    }
  };

  const shown = workout && workout.user === user ? workout.shown : null;
  if (!shown) {
    const kind = signedOut ? 'signin' : problem?.kind;
    return (
      <ScreenPanel title="Workout" onClose={close}>
        {kind ? (
          <View style={styles.column}>
            <Notice
              tone={kind === 'offline' ? 'warning' : 'error'}
              message={LOAD_ERRORS[kind] ?? `Couldn’t load this workout. ${problem?.message}`}
              actions={
                kind === 'signin'
                  ? [{ label: 'Sign in', onPress: () => router.push('/sign-in') }]
                  : kind === 'not-found'
                    ? undefined
                    : [
                        {
                          label: 'Try again',
                          onPress: () => {
                            setProblem(null);
                            setAttempt((n) => n + 1);
                          },
                        },
                      ]
              }
            />
          </View>
        ) : (
          <ActivityIndicator
            style={styles.loading}
            size="large"
            accessibilityLabel="Loading workout"
          />
        )}
      </ScreenPanel>
    );
  }

  const { summary, detail } = shown;
  const figures = mainFigures(shown);
  const main = [
    { label: 'Time', value: figures.time },
    { label: 'Distance', value: figures.distance },
    { label: 'Avg pace /500m', value: figures.pace },
    { label: 'Avg heart rate', value: figures.heartRate },
    { label: 'Effort', value: figures.effort },
  ];
  const muted = { color: theme.colors.onSurfaceVariant };
  const card = { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant };
  const pauses = detail?.pauses.length ?? 0;
  const about = [
    summary.ergName,
    pauses ? `${pauses} ${pauses === 1 ? 'pause' : 'pauses'}` : null,
  ].filter(Boolean);

  return (
    <ScreenPanel title={sportLabel(summary.sportType)} onClose={close}>
      <View style={styles.column}>
        <Text variant="bodyLarge" style={muted}>
          {[dateLabel(summary.startedAt), ...about].join(' · ')}
        </Text>
        {pending ? <PendingNotice pending={pending} /> : null}
        {deleteError ? <Notice tone="error" message={deleteError} /> : null}

        <View style={styles.tiles}>
          {main.map((f) => (
            <View key={f.label} style={[styles.tile, wide ? styles.tileWide : null, card]}>
              <Text variant="labelLarge" style={muted}>
                {f.label}
              </Text>
              <Text variant={wide ? 'headlineMedium' : 'headlineSmall'} style={styles.value}>
                {f.value}
              </Text>
            </View>
          ))}
        </View>
        {summary.totalsFrom === 'unverified' ? (
          <Notice message="An older app version saved this workout. Its distance can include metres from before Start." />
        ) : null}

        {detail?.structured ? <StepResults result={detail.structured} wide={wide} /> : null}

        <View style={[styles.more, card]}>
          {moreFigures(summary).map((f) => (
            <View key={f.label} style={[styles.moreItem, wide ? styles.moreItemWide : null]}>
              <Text variant="bodyMedium" style={muted}>
                {f.label}
              </Text>
              <Text variant="titleSmall">{f.value}</Text>
            </View>
          ))}
        </View>

        <Button
          mode="outlined"
          icon="delete-outline"
          textColor={theme.colors.error}
          style={styles.delete}
          loading={deleting}
          disabled={deleting || pending?.status === 'sending'}
          onPress={() => setConfirming(true)}>
          Delete workout
        </Button>
      </View>
      <ConfirmModal
        visible={confirming}
        title="Delete workout"
        message={
          isPending
            ? 'Delete this workout from this device? It is not in your account yet, so it can’t be recovered.'
            : 'Delete this workout from your account? It can’t be recovered. A copy on Strava stays there.'
        }
        keepLabel="Keep workout"
        confirmLabel="Delete"
        onCancel={() => setConfirming(false)}
        onConfirm={() => void confirmDelete()}
      />
    </ScreenPanel>
  );
}

const styles = StyleSheet.create({
  column: {
    width: '100%',
    maxWidth: 1100,
    alignSelf: 'center',
    gap: space.lg,
    paddingHorizontal: space.sm,
  },
  loading: { paddingVertical: space.xl * 2 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  tile: {
    flexGrow: 1,
    flexBasis: '45%',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    gap: space.xs,
  },
  tileWide: { flexBasis: 0 },
  value: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  more: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    borderWidth: 1,
    borderRadius: 12,
    padding: space.md,
  },
  moreItem: {
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: space.xs,
    paddingHorizontal: space.sm,
  },
  moreItemWide: { width: '50%', paddingHorizontal: space.lg },
  delete: { alignSelf: 'center', minWidth: 220 },
});
