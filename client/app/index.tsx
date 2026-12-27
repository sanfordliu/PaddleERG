import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, IconButton, Text, useTheme } from 'react-native-paper';
import { ConnectButton } from '@/src/components/ConnectButton';
import { Notice } from '@/src/components/Notice';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { space } from '@/src/theme';
import { workoutScreenHref } from '@/src/workouts/freePaddle';

export default function HomeScreen() {
  const theme = useTheme();
  const connection = useWorkoutStore((s) => s.connection);
  const hrConnection = useWorkoutStore((s) => s.hrConnection);
  const error = useWorkoutStore((s) => s.error);
  const clearError = useWorkoutStore((s) => s.clearError);
  const reconnecting = connection === 'reconnecting';
  const hrReconnecting = hrConnection === 'reconnecting';

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: theme.colors.background }]}
      edges={['top', 'left', 'right', 'bottom']}>
      <View style={styles.shell}>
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

        {error ? <Notice tone="error" message={error} onDismiss={clearError} /> : null}

        <View style={styles.actions}>
          <ConnectButton kind="erg" label={reconnecting ? 'Choose ERG' : 'Connect ERG'} />
          <ConnectButton kind="hr" label={hrReconnecting ? 'Choose HR' : 'Connect HR'} />
          <Button
            mode="contained"
            icon="play"
            buttonColor={theme.colors.tertiary}
            textColor={theme.colors.onTertiary}
            contentStyle={styles.startContent}
            accessibilityLabel="Start workout"
            onPress={() => router.push(workoutScreenHref())}>
            Start workout
          </Button>
        </View>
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
    gap: space.lg,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', marginLeft: -8 },
  brandIcon: { margin: 0 },
  brand: { fontWeight: '800', letterSpacing: -0.4 },
  actions: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    gap: space.md,
    marginTop: space.xl,
  },
  startContent: { minHeight: 48 },
});
