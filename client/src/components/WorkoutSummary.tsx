import { StyleSheet, View } from 'react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import { formatDuration, formatPace } from '@/src/metrics/catalog';
import { space } from '@/src/theme';
import type { LiveMetrics, WorkoutSample } from '@/src/ble/types';

interface Props {
  workout: {
    startedAt: number;
    endedAt: number;
    metrics: LiveMetrics;
    samples: WorkoutSample[];
  };
  saved: boolean;
  canResume: boolean;
  onSave: () => void;
  onShare: () => void;
  onDiscard: () => void;
  onResume: () => void;
  onDone: () => void;
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  const theme = useTheme();
  return (
    <View style={styles.summaryRow}>
      <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
        {label}
      </Text>
      <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
        {value}
      </Text>
    </View>
  );
}

/** Finished-workout summary. Metrics stay on the board behind this panel. */
export function WorkoutSummary({
  workout,
  saved,
  canResume,
  onSave,
  onShare,
  onDiscard,
  onResume,
  onDone,
}: Props) {
  const theme = useTheme();
  const elapsed =
    workout.metrics.elapsedSeconds ??
    Math.max(1, Math.round((workout.endedAt - workout.startedAt) / 1000));
  const distance =
    workout.metrics.distanceMeters != null
      ? `${Math.round(workout.metrics.distanceMeters)} m`
      : '—';
  const pace = formatPace(workout.metrics.averagePaceSecondsPer500m);
  const when = new Date(workout.startedAt).toLocaleString();

  return (
    <View
      style={[
        styles.wrap,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.outlineVariant,
          borderRadius: theme.roundness,
        },
      ]}>
      <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
        Workout summary
      </Text>
      <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
        {saved
          ? 'Saved on this device. Share it, or close to start another workout.'
          : 'Save, share, discard, or resume this workout.'}
      </Text>

      <View
        style={[
          styles.summary,
          {
            backgroundColor: theme.colors.surfaceVariant,
            borderRadius: theme.roundness,
          },
        ]}>
        <SummaryRow label="Started" value={when} />
        <SummaryRow label="Duration" value={formatDuration(elapsed)} />
        <SummaryRow label="Distance" value={distance} />
        <SummaryRow label="Avg pace" value={pace === '—' ? '—' : `${pace} /500m`} />
      </View>

      <View style={styles.actions}>
        {!saved ? (
          <Button mode="contained" onPress={onSave} accessibilityLabel="Save workout">
            Save
          </Button>
        ) : null}
        <Button mode="contained-tonal" onPress={onShare} accessibilityLabel="Share workout">
          Share
        </Button>
        {!saved && canResume ? (
          <Button mode="contained" onPress={onResume} accessibilityLabel="Resume workout">
            Resume
          </Button>
        ) : null}
        {!saved ? (
          <Button
            mode="outlined"
            textColor={theme.colors.error}
            onPress={onDiscard}
            accessibilityLabel="Discard workout">
            Discard
          </Button>
        ) : (
          <Button mode="contained" onPress={onDone} accessibilityLabel="Close summary">
            Done
          </Button>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    borderWidth: 1,
    padding: space.lg,
    gap: space.md,
  },
  summary: {
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    gap: space.sm,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: space.md,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
  },
});
