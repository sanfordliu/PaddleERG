import { StyleSheet, View } from 'react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import { AppModal } from '@/src/components/AppModal';
import { space } from '@/src/theme';

const STEPS = [
  'Paddle easy for 5 minutes.',
  'Paddle for 10 minutes at the hardest pace you can hold evenly. Do not pause.',
  'Paddle easy for 5 minutes, then finish.',
  'Choose "Very hard" or "Max" for effort, and save.',
];

/** Instructions for the short test that sets pace bands. Recording works as in any workout. */
export function TestWorkoutModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const theme = useTheme();
  return (
    <AppModal
      visible={visible}
      title="20-minute test workout"
      onClose={onClose}
      closeAccessibilityLabel="Close test workout">
      <View style={styles.content}>
        <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
          One hard, even effort shows what pace you can hold. Start a workout as usual, then:
        </Text>
        {STEPS.map((step, i) => (
          <Text key={step} variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
            {`${i + 1}. ${step}`}
          </Text>
        ))}
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          Skip the test if you are ill, injured or have been told to avoid hard exercise. Stop if you
          feel chest pain, faint or unusually breathless.
        </Text>
        <Button mode="contained" onPress={onClose} style={styles.done}>
          Got it
        </Button>
      </View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  content: { gap: space.lg, paddingHorizontal: space.md, paddingTop: space.sm },
  done: { alignSelf: 'flex-start' },
});
