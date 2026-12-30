import { useEffect } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { IconButton, Text, useTheme } from 'react-native-paper';
import { ConnectButton } from '@/src/components/ConnectButton';
import { Notice } from '@/src/components/Notice';
import { PrimaryTabs, type PrimaryTab } from '@/src/components/PrimaryTabs';
import { LogHome } from '@/src/components/history/LogHome';
import { PlanHome } from '@/src/components/workouts/PlanHome';
import { WorkoutsLibrary } from '@/src/components/workouts/WorkoutsLibrary';
import { useActivePlan } from '@/src/account/useActivePlan';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { space } from '@/src/theme';
import { useFinishNotice } from '@/src/workouts/finishNotice';
import { defaultHomeTab, requestedHomeTab, type HomeTab } from '@/src/workouts/homeTab';

const HOME_TABS: readonly PrimaryTab<HomeTab>[] = [
  { key: 'plan', label: 'Plan' },
  { key: 'workouts', label: 'Workouts' },
  { key: 'log', label: 'Log' },
];

export default function HomeScreen() {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const compactHeader = width < 700;
  const params = useLocalSearchParams<{ tab?: string }>();
  const requested = requestedHomeTab(params.tab);
  const { known, hasPlan } = useActivePlan();
  const tab = requested ?? (known ? defaultHomeTab(hasPlan) : 'plan');
  const connection = useWorkoutStore((s) => s.connection);
  const hrConnection = useWorkoutStore((s) => s.hrConnection);
  const error = useWorkoutStore((s) => s.error);
  const clearError = useWorkoutStore((s) => s.clearError);
  const hrError = useWorkoutStore((s) => s.hrError);
  const clearHrError = useWorkoutStore((s) => s.clearHrError);
  const phase = useWorkoutStore((s) => s.phase);
  const leadIn = useWorkoutStore((s) => s.leadIn);
  const finished = useFinishNotice((s) => s.text);
  const clearFinished = useFinishNotice((s) => s.setText);

  useEffect(() => {
    if (phase !== 'idle' || leadIn) router.replace('/workout');
  }, [phase, leadIn]);

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: theme.colors.background }]}
      edges={['top', 'left', 'right', 'bottom']}>
      <View style={styles.shell}>
        <View style={[styles.header, compactHeader && styles.headerStacked]}>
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

        {error ? <Notice tone="error" message={error} onDismiss={clearError} /> : null}
        {hrError ? <Notice tone="warning" message={hrError} onDismiss={clearHrError} /> : null}
        {finished ? (
          <Notice tone="success" message={finished} onDismiss={() => clearFinished(null)} />
        ) : null}

        <PrimaryTabs
          tabs={HOME_TABS}
          value={tab}
          onChange={(next) => router.setParams({ tab: next })}
          equal
        />

        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          {!requested && !known ? null : tab === 'plan' ? (
            <PlanHome />
          ) : tab === 'workouts' ? (
            <WorkoutsLibrary />
          ) : (
            <LogHome />
          )}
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
  scroll: { paddingBottom: space.lg },
});
