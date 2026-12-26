import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { Icon, Text, TouchableRipple, useTheme } from 'react-native-paper';
import { dateLabel, mainFigures, sportLabel } from '@/src/account/format';
import type { AccountWorkout } from '@/src/account/types';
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
  const theme = useTheme();
  const { summary } = workout;
  const figures = mainFigures(workout);
  const muted = { color: theme.colors.onSurfaceVariant };
  const when = dateLabel(summary.startedAt);
  const sport = sportLabel(summary.sportType);

  const title = (
    <View style={wide ? styles.title : styles.phoneTitle}>
      <Text variant="titleMedium" style={styles.bold} numberOfLines={1}>
        {summary.plannedName ?? sport}
      </Text>
      <Text variant="bodySmall" style={muted} numberOfLines={1}>
        {summary.plannedName ? `${when} · ${sport}` : when}
      </Text>
    </View>
  );
  return (
    <TouchableRipple
      onPress={() => router.push({ pathname: '/history/[id]', params: { id: workout.id } })}
      accessibilityRole="button"
      accessibilityLabel={`${summary.plannedName ?? sport}, ${when}, ${figures.time}, ${figures.distance}`}
      style={[
        styles.card,
        { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
      ]}>
      {wide ? (
        <View style={styles.row}>
          {title}
          {COLUMNS.map((c) => (
            <Text key={c.key} variant="bodyLarge" style={styles.cell} numberOfLines={1}>
              {figures[c.key]}
            </Text>
          ))}
          <View style={styles.chevron}>
            <Icon source="chevron-right" size={24} color={theme.colors.onSurfaceVariant} />
          </View>
        </View>
      ) : (
        <View style={styles.phone}>
          <View style={styles.phoneTop}>
            {title}
            <Icon source="chevron-right" size={24} color={theme.colors.onSurfaceVariant} />
          </View>
          <View style={styles.phoneFigures}>
            {COLUMNS.map((c) => (
              <View key={c.key} style={styles.phoneFigure}>
                <Text variant="labelSmall" style={muted}>
                  {'phoneLabel' in c ? c.phoneLabel : c.label}
                </Text>
                <Text variant="titleSmall">{figures[c.key]}</Text>
              </View>
            ))}
          </View>
        </View>
      )}
    </TouchableRipple>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
  },
  header: { paddingVertical: 0 },
  title: { flex: 2.4, minWidth: 0 },
  cell: { flex: 1, textAlign: 'right', fontVariant: ['tabular-nums'] },
  chevron: { width: 24 },
  bold: { fontWeight: '700' },
  phone: { paddingVertical: space.md, paddingHorizontal: space.lg, gap: space.sm },
  phoneTop: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  phoneTitle: { flex: 1, minWidth: 0 },
  phoneFigures: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.lg, rowGap: space.xs },
  phoneFigure: { flexGrow: 1 },
});
