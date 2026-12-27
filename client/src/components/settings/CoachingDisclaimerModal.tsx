import { StyleSheet, View } from 'react-native';
import { Button, Text } from 'react-native-paper';
import { COACHING_AI_DISCLAIMER } from '@/src/account/coachingDisclaimer';
import { AppModal } from '@/src/components/AppModal';
import { space } from '@/src/theme';

interface Props {
  visible: boolean;
  busy?: boolean;
  onCancel: () => void;
  onAccept: () => void;
}

/** First Coaching AI tap: Accept records the disclaimer, Cancel stays on the current screen. */
export function CoachingDisclaimerModal({ visible, busy, onCancel, onAccept }: Props) {
  return (
    <AppModal
      visible={visible}
      title="Coaching AI"
      onClose={onCancel}
      closeAccessibilityLabel="Cancel Coaching AI disclaimer">
      <View style={styles.content}>
        <Text variant="bodyLarge">{COACHING_AI_DISCLAIMER}</Text>
        <Button mode="contained-tonal" onPress={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button mode="contained" onPress={onAccept} disabled={busy}>
          Accept
        </Button>
      </View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: space.md,
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
  },
});
