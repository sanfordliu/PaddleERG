import { StyleSheet, View } from 'react-native';
import { Text, useTheme } from 'react-native-paper';
import { HealthSyncCard } from '@/src/components/history/HealthSyncCard';
import { HistoryContent } from '@/src/components/history/HistoryContent';
import { space } from '@/src/theme';

/** Home Log tab: finished workouts, titled to match the tab. */
export function LogHome() {
  const theme = useTheme();
  return (
    <View style={styles.wrap}>
      <Text
        variant="headlineSmall"
        accessibilityRole="header"
        style={[styles.title, { color: theme.colors.onSurface }]}>
        Log
      </Text>
      <HealthSyncCard />
      <HistoryContent signInFrom="log" />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%', gap: space.sm },
  title: { fontWeight: '700', paddingHorizontal: space.sm },
});
