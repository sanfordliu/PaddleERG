import { StyleSheet, View } from 'react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import { AppModal } from '@/src/components/AppModal';
import { space } from '@/src/theme';

interface Props {
  visible: boolean;
  title: string;
  message: string;
  keepLabel: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Asks before something is lost. */
export function ConfirmModal({
  visible,
  title,
  message,
  keepLabel,
  confirmLabel,
  onCancel,
  onConfirm,
}: Props) {
  const theme = useTheme();
  return (
    <AppModal visible={visible} title={title} onClose={onCancel}>
      <View style={styles.content}>
        <Text variant="bodyLarge">{message}</Text>
        <Button mode="contained-tonal" onPress={onCancel}>
          {keepLabel}
        </Button>
        <Button
          mode="contained"
          buttonColor={theme.colors.error}
          textColor={theme.colors.onError}
          onPress={onConfirm}>
          {confirmLabel}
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
