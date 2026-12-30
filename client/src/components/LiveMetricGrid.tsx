import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { Surface, Text, useTheme } from 'react-native-paper';
import type { LiveMetrics } from '@/src/ble/types';
import { getMetricDef, type MetricId } from '@/src/metrics/catalog';
import { MAX_TILES, useLayoutStore } from '@/src/store/layoutStore';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { space, zoneSwatches } from '@/src/theme';
import { useAthleteStore } from '@/src/store/athleteStore';
import { livePace, liveStep, paceBar, structuredTileValue } from '@/src/workouts/liveProgress';

const SIDE_COLOR = {
  in: zoneSwatches.targetIn,
  ahead: zoneSwatches.targetUnderFar,
  behind: zoneSwatches.targetOverNear,
} as const;

function columnCount(width: number, height: number): number {
  if (width < height) return 2;
  if (width < 900) return 2;
  return 3;
}

function chunk<T>(items: T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

export function LiveMetricGrid({ metrics }: { metrics: LiveMetrics }) {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const wide = width >= height;
  const tileIds = useLayoutStore((s) => s.tileIds).slice(0, MAX_TILES);
  const run = useWorkoutStore((s) => s.intervalRun);
  const step = liveStep(run);
  const manualPace = useAthleteStore((s) => s.bands.pace);
  let pace = livePace(run, metrics);
  if (
    pace &&
    run?.workout.coaching &&
    manualPace?.userModified &&
    manualPace.enabled &&
    manualPace.lo != null &&
    manualPace.hi != null
  ) {
    pace = paceBar({ type: 'pace', secondsPer500m: (manualPace.lo + manualPace.hi) / 2 }, metrics, {
      lo: manualPace.lo,
      hi: manualPace.hi,
      easy: false,
    });
  }
  const columns = columnCount(width, height);
  const rows = chunk(tileIds, columns);

  return (
    <View style={styles.wrap}>
      {step ? (
        <Text variant="titleSmall" style={{ color: theme.colors.onSurfaceVariant }}>
          {step.line}
        </Text>
      ) : null}
      <View style={styles.grid}>
        {rows.map((row, rowIndex) => (
          <View key={`row-${rowIndex}`} style={styles.row}>
            {row.map((id) => (
              <View key={id} style={styles.cell}>
                <LiveTile
                  id={id}
                  value={tileValue(id, metrics, step)}
                  bar={step?.bar?.tile === id ? step.bar : null}
                  pace={id === 'pace' ? pace : null}
                  rest={Boolean(step?.rest && id === 'pace')}
                  wide={wide}
                />
              </View>
            ))}
            {row.length < columns
              ? Array.from({ length: columns - row.length }, (_, i) => (
                  <View key={`pad-${i}`} style={styles.cell} />
                ))
              : null}
          </View>
        ))}
      </View>
    </View>
  );
}

function tileValue(
  id: MetricId,
  metrics: LiveMetrics,
  step: ReturnType<typeof liveStep>
): string {
  if (step && (id === 'elapsed' || id === 'distance')) {
    return structuredTileValue(id, step.progress);
  }
  const def = getMetricDef(id);
  return def.format(def.getValue(metrics));
}

function LiveTile({
  id,
  value,
  bar,
  pace,
  rest,
  wide,
}: {
  id: MetricId;
  value: string;
  bar: { label: string; detail: string; fraction: number } | null;
  pace: ReturnType<typeof livePace>;
  rest: boolean;
  wide: boolean;
}) {
  const theme = useTheme();
  const def = getMetricDef(id);
  return (
    <Surface
      accessible
      accessibilityLabel={def.label}
      style={[styles.tile, { backgroundColor: theme.colors.surface, flex: 1 }]}
      elevation={0}
      mode="flat">
      <Text variant="titleSmall" style={{ color: theme.colors.onSurfaceVariant, fontWeight: '700' }}>
        {def.label}
      </Text>
      <Text
        style={[styles.value, { color: theme.colors.onSurface }]}
        numberOfLines={1}>
        {value}
      </Text>
      <Text style={{ color: theme.colors.onSurfaceVariant }}>{def.unit || ' '}</Text>
      <View style={styles.footer}>
        {bar ? (
          <>
            <View style={[styles.caption, wide ? styles.captionRow : styles.captionStack]}>
              <Text style={[styles.captionText, { color: theme.colors.onSurfaceVariant }]}>
                {bar.label}
              </Text>
              <Text
                style={[styles.remaining, { color: theme.colors.onSurface }]}
                numberOfLines={1}>
                {bar.detail}
              </Text>
            </View>
            <View style={[styles.track, { backgroundColor: theme.colors.secondaryContainer }]}>
              <View
                style={[
                  styles.fill,
                  {
                    width: `${Math.min(100, Math.max(0, bar.fraction * 100))}%`,
                    backgroundColor: theme.colors.primary,
                  },
                ]}
              />
            </View>
          </>
        ) : null}
        {pace ? (
          <>
            {wide ? (
              <View style={[styles.caption, styles.captionRow]}>
                <Text style={[styles.captionText, { color: theme.colors.onSurfaceVariant }]}>Slower</Text>
                <Text style={[styles.captionText, { color: theme.colors.onSurfaceVariant }]}>
                  {pace.targetLabel}
                </Text>
                <Text style={[styles.captionText, { color: theme.colors.onSurfaceVariant }]}>Faster</Text>
              </View>
            ) : (
              <Text
                style={[styles.captionText, styles.paceTarget, { color: theme.colors.onSurfaceVariant }]}>
                {pace.targetLabel}
              </Text>
            )}
            <View style={[styles.paceTrack, { backgroundColor: theme.colors.secondaryContainer }]}>
              <View
                style={[
                  styles.band,
                  {
                    left: `${pace.rangeLeft}%`,
                    width: `${pace.rangeWidth}%`,
                    backgroundColor: '#143a24',
                  },
                ]}
              />
              {pace.mark != null ? (
                <View style={[styles.mark, { left: `${pace.mark}%` }]} />
              ) : null}
            </View>
            <Text
              style={[
                styles.status,
                { color: pace.side ? SIDE_COLOR[pace.side] : theme.colors.onSurfaceVariant },
              ]}>
              {pace.status}
            </Text>
          </>
        ) : null}
        {rest ? (
          <Text style={[styles.status, { color: '#8b95a1' }]}>No pace target</Text>
        ) : null}
      </View>
    </Surface>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, width: '100%', minHeight: 0, gap: space.sm },
  grid: { flex: 1, gap: space.md, minHeight: 0 },
  row: { flex: 1, flexDirection: 'row', gap: space.md, minHeight: 0 },
  cell: { flex: 1, minWidth: 0, minHeight: 0 },
  tile: {
    flex: 1,
    height: '100%',
    borderRadius: 16,
    padding: 12,
    justifyContent: 'flex-start',
    overflow: 'hidden',
  },
  value: {
    fontSize: 34,
    fontWeight: '700',
    marginTop: 6,
    fontVariant: ['tabular-nums'],
  },
  footer: { marginTop: 'auto', paddingTop: 6, gap: 4, flexShrink: 0, width: '100%' },
  caption: { width: '100%', gap: 2 },
  captionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  captionStack: { flexDirection: 'column', alignItems: 'flex-start' },
  captionText: { fontSize: 12 },
  remaining: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  paceTarget: { textAlign: 'center' },
  track: { height: 10, width: '100%', alignSelf: 'stretch', borderRadius: 999, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 999 },
  paceTrack: { height: 12, borderRadius: 999, justifyContent: 'center' },
  band: { position: 'absolute', top: 0, bottom: 0, borderRadius: 999 },
  mark: {
    position: 'absolute',
    top: -4,
    width: 4,
    height: 20,
    marginLeft: -2,
    borderRadius: 2,
    backgroundColor: '#f4f8fc',
  },
  status: { fontSize: 13, fontWeight: '700' },
});
