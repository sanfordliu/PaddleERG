import { StyleSheet, View } from 'react-native';
import { Text, useTheme } from 'react-native-paper';
import { isWebBluetoothSupported } from '@/src/ble/adapter';
import { ConnectButton } from '@/src/components/ConnectButton';
import { Notice } from '@/src/components/Notice';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { space } from '@/src/theme';

/** Says why Start is off, with the button that fixes it. */
export function StartBlocked({ reason }: { reason: 'erg' | 'session' | null }) {
  const theme = useTheme();
  const error = useWorkoutStore((s) => s.error);
  const clearError = useWorkoutStore((s) => s.clearError);
  if (!reason) return null;
  if (reason === 'session') {
    return <Notice message="Finish and close the current workout before starting another." />;
  }
  return (
    <View style={[styles.wrap, { backgroundColor: theme.colors.surfaceVariant }]}>
      <View style={styles.row}>
        <Text variant="bodyMedium" style={styles.text}>
          {isWebBluetoothSupported()
            ? 'Connect your ERG to start a workout.'
            : 'Starting a workout needs Chrome or Edge with Bluetooth.'}
        </Text>
        <ConnectButton />
      </View>
      {error ? <Notice tone="error" message={error} onDismiss={clearError} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderRadius: 12, padding: space.md, gap: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.md },
  text: { flex: 1, minWidth: 160 },
});
