import { StyleSheet, View } from 'react-native';
import { Text, useTheme } from 'react-native-paper';
import { stepRow, type StepRow } from '@/src/account/format';
import { space } from '@/src/theme';
import type { StructuredResult } from '@/src/workouts/core/engine';
import { expandWorkout } from '@/src/workouts/core/format';
import { totalsLabel, workoutDescription } from '@/src/workouts/core/labels';

const COLUMNS = [
  { key: 'time', label: 'Time' },
  { key: 'distance', label: 'Distance' },
  { key: 'pace', label: 'Avg pace' },
  { key: 'heartRate', label: 'Avg HR' },
] as const;

/** The plan as it was at the start, and what was done in each step. */
export function StepResults({ result, wide }: { result: StructuredResult; wide: boolean }) {
  const theme = useTheme();
  const { workout, steps } = result;
  const planned = expandWorkout(workout).length;
  const muted = { color: theme.colors.onSurfaceVariant };
  const rows = steps.map((step) => stepRow(workout, step));
  const reached =
    steps.length < planned ? `${steps.length} of ${planned} steps reached` : `${planned} steps`;
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
      ]}>
      <View style={styles.plan}>
        <Text variant="titleMedium" style={styles.bold}>
          {workout.name}
        </Text>
        <Text variant="bodyMedium">{workoutDescription(workout)}</Text>
        <Text variant="bodySmall" style={muted}>
          {totalsLabel(workout)} planned, {reached}
        </Text>
      </View>
      {wide && rows.length > 0 ? (
        <View style={styles.row}>
          <Text variant="labelLarge" style={[styles.step, muted]}>
            Step
          </Text>
          <Text variant="labelLarge" style={[styles.cell, muted]}>
            Target
          </Text>
          {COLUMNS.map((c) => (
            <Text key={c.key} variant="labelLarge" style={[styles.cell, muted]}>
              {c.label}
            </Text>
          ))}
          <Text variant="labelLarge" style={[styles.cell, muted]}>
            Result
          </Text>
        </View>
      ) : null}
      {rows.map((row) => (
        <Row key={row.key} row={row} wide={wide} />
      ))}
    </View>
  );
}

function Row({ row, wide }: { row: StepRow; wide: boolean }) {
  const theme = useTheme();
  const muted = { color: theme.colors.onSurfaceVariant };
  const outcome = { color: row.outcome === 'Done' ? theme.colors.onSurfaceVariant : '#f0883e' };
  const background = row.rest ? null : { backgroundColor: theme.colors.surfaceVariant };
  const name = (
    <View style={styles.step}>
      <Text variant="bodyLarge" style={row.rest ? muted : styles.bold}>
        {row.step}
      </Text>
      {row.round ? (
        <Text variant="bodySmall" style={muted}>
          Round {row.round}
        </Text>
      ) : null}
    </View>
  );
  if (wide) {
    return (
      <View style={[styles.row, background]}>
        {name}
        <Text variant="bodyLarge" style={styles.cell}>
          {row.target ?? ''}
        </Text>
        {COLUMNS.map((c) => (
          <Text key={c.key} variant="bodyLarge" style={styles.cell}>
            {row[c.key]}
          </Text>
        ))}
        <Text variant="bodyLarge" style={[styles.cell, outcome]}>
          {row.outcome}
        </Text>
      </View>
    );
  }
  return (
    <View style={[styles.phoneRow, background]}>
      <View style={styles.phoneTop}>
        {name}
        <View style={styles.phoneResult}>
          <Text variant="bodyMedium" style={outcome}>
            {row.outcome}
          </Text>
          {row.target ? (
            <Text variant="bodySmall" style={muted}>
              Target {row.target}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.phoneTop}>
        {COLUMNS.map((c) => (
          <View key={c.key} style={styles.phoneCell}>
            <Text variant="labelSmall" style={muted}>
              {c.label}
            </Text>
            <Text variant="bodyMedium" style={styles.figure}>
              {row[c.key]}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, overflow: 'hidden', paddingBottom: space.xs },
  plan: { padding: space.lg, gap: 2 },
  bold: { fontWeight: '700' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.sm,
    paddingHorizontal: space.lg,
  },
  step: { flex: 1.6, minWidth: 0 },
  cell: { flex: 1, textAlign: 'right', fontVariant: ['tabular-nums'] },
  phoneRow: { paddingVertical: space.sm, paddingHorizontal: space.lg, gap: space.xs },
  phoneTop: { flexDirection: 'row', gap: space.sm },
  phoneResult: { alignItems: 'flex-end' },
  phoneCell: { flex: 1 },
  figure: { fontVariant: ['tabular-nums'] },
});
