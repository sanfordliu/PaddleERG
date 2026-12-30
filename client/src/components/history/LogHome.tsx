import { StyleSheet, View } from 'react-native';
import { HealthSyncCard } from '@/src/components/history/HealthSyncCard';
import { HistoryContent } from '@/src/components/history/HistoryContent';
import { space } from '@/src/theme';

/** Home Log tab: finished workouts. The tab already names the page. */
export function LogHome() {
  return (
    <View style={styles.wrap}>
      <HealthSyncCard />
      <HistoryContent signInFrom="log" />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%', gap: space.sm },
});
