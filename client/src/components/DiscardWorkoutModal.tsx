import { StyleSheet, View } from 'react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import { AppModal } from '@/src/components/AppModal';
import { space } from '@/src/theme';

interface Props {
  visible: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Confirms an intentional discard before the live session is reset. */
export function DiscardWorkoutModal({ visible, onCancel, onConfirm }: Props) {
  const theme = useTheme();
  return (
    <AppModal
      visible={visible}
      title="Discard workout"
      onClose={onCancel}
      closeAccessibilityLabel="Cancel discard workout">
      <View style={styles.content}>
        <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
          Discard this workout? Elapsed time and recorded data will be cleared.
        </Text>
        <View style={styles.actions}>
          <Button mode="contained-tonal" onPress={onCancel} accessibilityLabel="Keep workout">
            Keep workout
          </Button>
          <Button
            mode="contained"
            buttonColor={theme.colors.error}
            textColor={theme.colors.onError}
            onPress={onConfirm}
            accessibilityLabel="Confirm discard workout">
            Discard
          </Button>
        </View>
      </View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: space.lg,
    paddingHorizontal: space.md,
    paddingTop: space.sm,
  },
  actions: {
    gap: space.md,
  },
});
