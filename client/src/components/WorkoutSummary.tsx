import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Switch, Text, useTheme } from 'react-native-paper';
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
  onSave: (shareAfterSave: boolean) => void;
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
  onDiscard,
  onResume,
  onDone,
}: Props) {
  const theme = useTheme();
  const [shareOnSave, setShareOnSave] = useState(false);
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
          ? 'Saved on this device. Close to start another workout.'
          : 'Save, discard, or resume this workout. Turn on Share to upload after saving.'}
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

      {!saved ? (
        <View
          style={[
            styles.shareToggle,
            {
              backgroundColor: theme.colors.surfaceVariant,
              borderRadius: theme.roundness,
            },
          ]}>
          <View style={styles.shareCopy}>
            <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
              Share
            </Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
              Upload to Strava after Save
            </Text>
          </View>
          <Switch
            value={shareOnSave}
            onValueChange={setShareOnSave}
            accessibilityLabel={`Share after save ${shareOnSave ? 'on' : 'off'}`}
          />
        </View>
      ) : null}

      <View style={styles.actions}>
        {!saved ? (
          <Button
            mode="contained"
            onPress={() => onSave(shareOnSave)}
            accessibilityLabel="Save workout">
            Save
          </Button>
        ) : null}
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
  shareToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
  },
  shareCopy: {
    flex: 1,
    gap: 2,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
  },
});
