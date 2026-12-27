import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { IconButton, Text, TouchableRipple, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { accountApi } from '@/src/account/api';
import { nextPlanSession, type PlanState } from '@/src/account/plan';
import { ConnectButton } from '@/src/components/ConnectButton';
import { Notice } from '@/src/components/Notice';
import { BUILT_IN_WORKOUTS } from '@paddleerg/shared';
import { selectAuthUserId, useAuthStore } from '@/src/store/authStore';
import { useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { space } from '@/src/theme';
import { totalsLabel, workoutDescription } from '@/src/workouts/core/labels';
import { FREE_PADDLE_NAME } from '@/src/workouts/freePaddle';
import { useStartWorkout } from '@/src/workouts/useStartWorkout';
import type { StructuredWorkout } from '@/src/workouts/core/format';

/** Pick any library workout without advancing the saved plan. */
export default function ChooseWorkoutScreen() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const compactHeader = width < 700;
  const connection = useWorkoutStore((s) => s.connection);
  const hrConnection = useWorkoutStore((s) => s.hrConnection);
  const workouts = useWorkoutLibraryStore((s) => s.workouts);
  const { blocked, start, startFreePaddle } = useStartWorkout();
  const canStart = blocked == null;
  const userId = useAuthStore(selectAuthUserId);
  const [plan, setPlan] = useState<PlanState | null>(null);
  const next = nextPlanSession(plan);

  useEffect(() => {
    if (!userId) return;
    void accountApi
      .getPlan(userId)
      .then((reply) => setPlan(reply.plan))
      .catch(() => setPlan(null));
  }, [userId]);

  const card = (workout: StructuredWorkout, lines: string[], onStart: () => void, onOpen?: () => void) => (
    <View
      key={workout.id}
      style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant }]}>
      {onOpen ? (
        <TouchableRipple style={styles.cardText} onPress={onOpen} accessibilityRole="button">
          <View style={styles.cardTextInner}>
            <Text variant="titleMedium" style={styles.name}>
              {workout.name}
            </Text>
            {lines.map((line) => (
              <Text key={line} variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                {line}
              </Text>
            ))}
          </View>
        </TouchableRipple>
      ) : (
        <View style={styles.cardText}>
          <View style={styles.cardTextInner}>
            <Text variant="titleMedium" style={styles.name}>
              {workout.name}
            </Text>
            {lines.map((line) => (
              <Text key={line} variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                {line}
              </Text>
            ))}
          </View>
        </View>
      )}
      <IconButton
        icon="play"
        mode="contained"
        size={22}
        containerColor={canStart ? theme.colors.primary : theme.colors.secondaryContainer}
        iconColor={canStart ? theme.colors.onPrimary : theme.colors.onSurfaceVariant}
        disabled={!canStart}
        accessibilityLabel={`Start ${workout.name}`}
        onPress={onStart}
      />
    </View>
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.colors.background }]} edges={['top', 'left', 'right']}>
      <View style={styles.shell}>
        <View style={[styles.header, compactHeader && styles.headerStacked]}>
          <View style={styles.brandRow}>
            <IconButton
              icon="kayaking"
              size={26}
              iconColor={theme.colors.onBackground}
              style={styles.brandIcon}
            />
            <Text variant="headlineSmall" style={[styles.brand, { color: theme.colors.onBackground }]}>
              paddleerg
            </Text>
            {compactHeader ? (
              <IconButton
                icon="cog-outline"
                mode="contained-tonal"
                iconColor={theme.colors.onSurface}
                accessibilityLabel="Settings"
                onPress={() => router.push('/settings')}
                style={styles.settingsEnd}
              />
            ) : null}
          </View>
          <View style={styles.headerActions}>
            <ConnectButton
              kind="erg"
              label={connection === 'reconnecting' ? 'Choose ERG' : 'Connect ERG'}
              connectedLabel="ERG connected"
            />
            <ConnectButton
              kind="hr"
              label={hrConnection === 'reconnecting' ? 'Choose HR' : 'Connect HR'}
              connectedLabel="HR connected"
            />
            {compactHeader ? null : (
              <IconButton
                icon="cog-outline"
                mode="contained-tonal"
                iconColor={theme.colors.onSurface}
                accessibilityLabel="Settings"
                onPress={() => router.push('/settings')}
              />
            )}
          </View>
        </View>
        <ScrollView contentContainerStyle={styles.scroll}>
          <Notice
            message={
              next
                ? `This session is not following the plan. The next planned workout stays ${next.name}.`
                : 'This session is not following the plan.'
            }
          />
          {blocked === 'session' ? (
            <Notice message="Finish the current workout before starting another." />
          ) : null}
          <Text variant="titleSmall" style={{ color: theme.colors.onSurfaceVariant }}>
            Workouts
          </Text>
          <View
            style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant }]}>
            <View style={styles.cardText}>
              <View style={styles.cardTextInner}>
                <Text variant="titleMedium" style={styles.name}>
                  {FREE_PADDLE_NAME}
                </Text>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                  Just start paddling
                </Text>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                  No steps or targets
                </Text>
              </View>
            </View>
            <IconButton
              icon="play"
              mode="contained"
              size={22}
              containerColor={canStart ? theme.colors.primary : theme.colors.secondaryContainer}
              iconColor={canStart ? theme.colors.onPrimary : theme.colors.onSurfaceVariant}
              disabled={!canStart}
              accessibilityLabel={`Start ${FREE_PADDLE_NAME}`}
              onPress={startFreePaddle}
            />
          </View>
          {BUILT_IN_WORKOUTS.map(({ workout }) =>
            card(
              workout,
              [workoutDescription(workout), totalsLabel(workout)],
              () => start(workout),
              () => router.push({ pathname: '/workouts/edit', params: { id: workout.id } })
            )
          )}
          {workouts.map((workout) =>
            card(
              workout,
              [workoutDescription(workout), totalsLabel(workout)],
              () => start(workout),
              () => router.push({ pathname: '/workouts/edit', params: { id: workout.id } })
            )
          )}
          <Text
            accessibilityRole="link"
            onPress={() => router.replace('/')}
            style={[styles.back, { color: theme.colors.onSurfaceVariant }]}>
            Back to plan
          </Text>
        </ScrollView>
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
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  headerStacked: { flexDirection: 'column', alignItems: 'stretch' },
  brandRow: { flexDirection: 'row', alignItems: 'center', marginLeft: -8 },
  brandIcon: { margin: 0 },
  brand: { fontWeight: '800', letterSpacing: -0.4 },
  settingsEnd: { marginLeft: 'auto' },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: space.xs, flexWrap: 'wrap' },
  scroll: { paddingBottom: space.xl, gap: space.md },
  card: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 16,
    overflow: 'hidden',
    paddingRight: space.sm,
  },
  cardText: { flex: 1 },
  cardTextInner: { paddingVertical: space.md, paddingHorizontal: space.lg, gap: 2 },
  name: { fontWeight: '700' },
  back: { textAlign: 'center', fontWeight: '700', paddingVertical: space.lg },
});
