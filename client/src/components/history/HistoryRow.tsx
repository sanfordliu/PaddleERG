import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { Text, useTheme } from 'react-native-paper';
import { dateLabel, mainFigures, sportLabel } from '@/src/account/format';
import type { AccountWorkout } from '@/src/account/types';
import { ActionTile } from '@/src/components/ActionTile';
import { space } from '@/src/theme';

type Workout = Pick<AccountWorkout, 'id' | 'summary' | 'effortRating'>;

const COLUMNS = [
  { key: 'time', label: 'Time' },
  { key: 'distance', label: 'Distance' },
  { key: 'pace', label: 'Avg pace', phoneLabel: 'Pace' },
  { key: 'heartRate', label: 'Avg HR', phoneLabel: 'HR' },
  { key: 'effort', label: 'Effort' },
] as const;

/** Column titles for the wide layout. */
export function HistoryHeader() {
  const theme = useTheme();
  const color = { color: theme.colors.onSurfaceVariant };
  return (
    <View style={[styles.row, styles.header]}>
      <Text variant="labelLarge" style={[styles.title, color]}>
        Workout
      </Text>
      {COLUMNS.map((c) => (
        <Text key={c.key} variant="labelLarge" style={[styles.cell, color]}>
          {c.label}
        </Text>
      ))}
      <View style={styles.chevron} />
    </View>
  );
}

export function HistoryRow({ workout, wide }: { workout: Workout; wide: boolean }) {
  const { summary } = workout;
  const figures = mainFigures(workout);
  const when = dateLabel(summary.startedAt);
  const sport = sportLabel(summary.sportType);
  const title = summary.plannedName ?? sport;
  const line = summary.plannedName ? `${when} · ${sport}` : when;

  return (
    <ActionTile
      title={title}
      lines={[line]}
      open
      onPress={() => router.push({ pathname: '/history/[id]', params: { id: workout.id } })}
      pressLabel={`${title}, ${when}, ${figures.time}, ${figures.distance}`}
      chevron
      figures={{
        wide,
        items: COLUMNS.map((c) => ({
          key: c.key,
          label: 'phoneLabel' in c ? c.phoneLabel : c.label,
          value: figures[c.key],
        })),
      }}
    />
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: 0,
    paddingHorizontal: space.lg,
  },
  header: { paddingVertical: 0 },
  title: { flex: 2.4, minWidth: 0 },
  cell: { flex: 1, textAlign: 'right', fontVariant: ['tabular-nums'] },
  chevron: { width: 24 },
});
