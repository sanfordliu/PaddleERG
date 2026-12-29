import { useEffect } from 'react';
import { router } from 'expo-router';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { ActivityIndicator, Button, Text } from 'react-native-paper';
import { useAccountStore } from '@/src/account/accountStore';
import { useHistoryStore } from '@/src/account/historyStore';
import { usePendingStore, type PendingWorkout } from '@/src/account/pendingStore';
import { HistoryHeader, HistoryRow } from '@/src/components/history/HistoryRow';
import { ImportNotice } from '@/src/components/ImportNotice';
import { Notice } from '@/src/components/Notice';
import { PendingNotice } from '@/src/components/SaveStatusNotice';
import { selectSignedIn, useAuthStore } from '@/src/store/authStore';
import { space } from '@/src/theme';

const TABLE_BREAKPOINT = 900;

/** Where Sign in should return after the athlete asks from this list. */
export type HistorySignInFrom = 'history' | 'log';

/** Finished-workout list, including signed-out, loading, empty, error, and offline. */
export function HistoryContent({ signInFrom = 'history' }: { signInFrom?: HistorySignInFrom }) {
  const wide = useWindowDimensions().width >= TABLE_BREAKPOINT;
  const live = useAccountStore((s) => s.live);
  const checked = useAccountStore((s) => s.checked);
  const tokensLoaded = useAuthStore((s) => s.tokensLoaded);
  const signedIn = useAuthStore(selectSignedIn);

  let content = <Loading />;
  if (tokensLoaded && live) {
    content = signedIn ? (
      <History wide={wide} signInFrom={signInFrom} />
    ) : (
      <SignedOut from={signInFrom} />
    );
  } else if (checked) {
    content = <Text style={styles.center}>Accounts are not available right now.</Text>;
  }

  return <View style={styles.column}>{content}</View>;
}

const Loading = () => (
  <ActivityIndicator style={styles.loading} size="large" accessibilityLabel="Loading history" />
);

function SignedOut({ from }: { from: HistorySignInFrom }) {
  return (
    <View style={styles.message}>
      <Text variant="bodyLarge" style={styles.center}>
        Sign in to see the workouts in your account.
      </Text>
      <Button
        mode="contained"
        onPress={() => router.push({ pathname: '/sign-in', params: { from } })}>
        Sign in
      </Button>
    </View>
  );
}

function History({ wide, signInFrom }: { wide: boolean; signInFrom: HistorySignInFrom }) {
  const user = useHistoryStore((s) => s.user);
  const workouts = useHistoryStore((s) => s.workouts);
  const cursor = useHistoryStore((s) => s.cursor);
  const status = useHistoryStore((s) => s.status);
  const error = useHistoryStore((s) => s.error);
  const load = useHistoryStore((s) => s.load);
  const loadMore = useHistoryStore((s) => s.loadMore);
  const allPending = usePendingStore((s) => s.pending);
  const blocked = usePendingStore((s) => s.blocked);
  // Workouts of other people who used this browser stay hidden.
  const pending = allPending
    .filter((p) => p.owner !== null && p.owner === user)
    .sort((a, b) => b.workout.summary.startedAt - a.workout.summary.startedAt);

  // Whatever stops one from being sent stops them all, so say it once and not under every row.
  const isQueued = (p: PendingWorkout) => p.status === 'waiting' && p.onDevice;
  const firstQueued = blocked ? pending.find(isQueued) : undefined;

  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  const loading = status !== 'ready';
  const empty = !workouts.length && !pending.length;
  return (
    <>
      <ImportNotice always />
      {error ? (
        <Notice
          tone={error.kind === 'offline' ? 'warning' : 'error'}
          message={
            error.kind === 'offline'
              ? `You’re offline. ${workouts.length ? 'This list may be out of date.' : 'Your history loads when you’re connected again.'}`
              : error.kind === 'signin'
                ? 'Your sign-in expired. Sign in again to see your history.'
                : `Couldn’t load your history. ${error.message}`
          }
          actions={[
            error.kind === 'signin'
              ? {
                  label: 'Sign in',
                  onPress: () => router.push({ pathname: '/sign-in', params: { from: signInFrom } }),
                }
              : { label: 'Try again', onPress: () => void load() },
          ]}
        />
      ) : null}

      {pending.length > 0 ? (
        <View style={styles.list}>
          <Text variant="titleSmall">Not in your account yet</Text>
          {firstQueued ? <PendingNotice pending={firstQueued} /> : null}
          {pending.map((p) => (
            <View key={p.id} style={styles.pending}>
              <HistoryRow workout={p.workout} wide={wide} />
              {isQueued(p) ? null : <PendingNotice pending={p} />}
            </View>
          ))}
        </View>
      ) : null}

      {workouts.length > 0 ? (
        <View style={styles.list}>
          {wide ? <HistoryHeader /> : null}
          {workouts.map((w) => (
            <HistoryRow key={w.id} workout={w} wide={wide} />
          ))}
        </View>
      ) : null}
      {loading && !workouts.length ? <Loading /> : null}
      {!loading && !error && empty ? (
        <Text variant="bodyLarge" style={styles.center}>
          No workouts yet. Finish a workout and it shows up here.
        </Text>
      ) : null}
      {cursor ? (
        <Button
          mode="outlined"
          loading={loading}
          disabled={loading}
          style={styles.more}
          onPress={() => void loadMore()}>
          Load more
        </Button>
      ) : null}
    </>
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
  list: { gap: space.sm },
  pending: { gap: space.xs },
  loading: { paddingVertical: space.xl * 2 },
  message: { alignItems: 'center', gap: space.lg, paddingVertical: space.xl },
  center: { textAlign: 'center', paddingVertical: space.lg },
  more: { alignSelf: 'center', minWidth: 200 },
});
