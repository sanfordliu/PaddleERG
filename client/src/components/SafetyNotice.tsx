import { Linking, StyleSheet, View } from 'react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import { AppModal } from '@/src/components/AppModal';
import { PARQ_URL, SAFETY_NOTICE } from '@/src/safety/safety';
import { useSafetyGate } from '@/src/safety/gate';
import { space } from '@/src/theme';

/** Shown before the first workout. The PAR-Q+ questionnaire stays on its own site. */
export function SafetyNotice() {
  const theme = useTheme();
  const visible = useSafetyGate((s) => s.visible);
  const confirm = useSafetyGate((s) => s.confirm);
  const cancel = useSafetyGate((s) => s.cancel);
  const test = useSafetyGate((s) => s.test);

  return (
    <AppModal visible={visible} title="Before you start" onClose={cancel} closeAccessibilityLabel="Close safety notice">
      <View style={styles.content}>
        {test ? (
          <View style={{ gap: space.sm }}>
            <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
              {test === 'standard'
                ? 'This 16-minute test includes a 4-minute best effort. Do not pause during those 4 minutes.'
                : 'This gentle 16-minute test has three progressive stages. Keep every stage controlled.'}
            </Text>
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
              Use the same ergometer and resistance for later tests. If you switch sides, use the
              same switching pattern each time. Skip the test if you are ill, injured or have been
              told to avoid hard exercise.
            </Text>
          </View>
        ) : null}
        <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
          {SAFETY_NOTICE}
        </Text>
        <Button
          mode="text"
          onPress={() => void Linking.openURL(PARQ_URL)}
          accessibilityLabel="Open the PAR-Q+ questionnaire">
          Open the PAR-Q+ questionnaire
        </Button>
        <Button mode="contained" onPress={() => void confirm()}>
          I understand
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
