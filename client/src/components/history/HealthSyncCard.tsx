import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import {
  healthDataAvailable,
  readSyncedHealthSnapshot,
  type SyncedHealthSnapshot,
} from '@/src/health/healthKit';
import { space } from '@/src/theme';

/** Already-synced Apple Watch samples. This is not live workout heart rate. */
export function HealthSyncCard() {
  const theme = useTheme();
  const [available, setAvailable] = useState(false);
  const [snapshot, setSnapshot] = useState<SyncedHealthSnapshot | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void healthDataAvailable().then(setAvailable);
  }, []);

  if (!available) return null;

  const load = async () => {
    setBusy(true);
    try {
      setSnapshot(await readSyncedHealthSnapshot());
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.wrap}>
      <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
        Apple Health
      </Text>
      <Text style={{ color: theme.colors.onSurfaceVariant }}>
        Watch heart rate and workouts appear here after they sync to Health. This is not live BPM.
      </Text>
      <Button mode="contained-tonal" loading={busy} onPress={() => void load()}>
        {snapshot ? 'Refresh synced Health data' : 'Show synced Health data'}
      </Button>
      {snapshot?.heartRate[0] ? (
        <Text style={{ color: theme.colors.onSurface }}>
          Latest synced heart rate: {Math.round(snapshot.heartRate[0].bpm)} bpm
        </Text>
      ) : null}
      {snapshot?.workouts.slice(0, 3).map((workout) => (
        <Text key={workout.id} style={{ color: theme.colors.onSurfaceVariant }}>
          {workout.activityType} · {new Date(workout.startDate).toLocaleString()}
        </Text>
      ))}
      {snapshot?.paddleDistanceMeters != null ? (
        <Text style={{ color: theme.colors.onSurfaceVariant }}>
          Synced outdoor paddle distance: {Math.round(snapshot.paddleDistanceMeters)} m
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.sm, paddingHorizontal: space.sm, paddingBottom: space.md },
});
