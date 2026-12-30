import { StyleSheet, View } from 'react-native';
import { Button, Chip, Text, useTheme } from 'react-native-paper';
import { ActionTile } from '@/src/components/ActionTile';
import { SettingsSection } from '@/src/components/settings/SettingsSection';
import { useReorderDrag } from '@/src/components/workouts/useReorderDrag';
import { METRIC_CATALOG, getMetricDef, type MetricId } from '@/src/metrics/catalog';
import { MAX_TILES, useLayoutStore } from '@/src/store/layoutStore';
import { space } from '@/src/theme';

function metricLines(id: MetricId): string[] {
  const unit = getMetricDef(id).unit;
  return unit ? [unit] : [];
}

/** Choose which metrics appear on the workout screen and in what order. */
export function DisplayTab() {
  const theme = useTheme();
  const tileIds = useLayoutStore((s) => s.tileIds);
  const addTile = useLayoutStore((s) => s.addTile);
  const removeTile = useLayoutStore((s) => s.removeTile);
  const resetLayout = useLayoutStore((s) => s.resetLayout);
  const reorderById = useLayoutStore((s) => s.reorderById);
  const drag = useReorderDrag(tileIds, (from, to) => reorderById(from as MetricId, to as MetricId));

  const atLimit = tileIds.length >= MAX_TILES;
  const offIds = METRIC_CATALOG.map((m) => m.id).filter((id) => !tileIds.includes(id));

  return (
    <View>
      <View style={styles.intro}>
        <Text
          variant="bodyMedium"
          style={[styles.introText, { color: theme.colors.onSurfaceVariant }]}>
          Choose up to {MAX_TILES} metrics for the workout screen. Drag to reorder.
        </Text>
        <Chip compact mode="outlined" style={styles.counter}>
          {`${tileIds.length}/${MAX_TILES}`}
        </Chip>
      </View>

      <SettingsSection title="Shown">
        {tileIds.length === 0 ? (
          <Text
            variant="bodyMedium"
            style={[styles.empty, { color: theme.colors.onSurfaceVariant }]}>
            No metrics shown. Turn some on below.
          </Text>
        ) : null}
        <View style={styles.list}>
          {tileIds.map((id) => {
            const def = getMetricDef(id);
            const isDragging = drag.dragId === id;
            const isDragOver = drag.overId === id && drag.dragId !== id;
            return (
              <View key={id} ref={drag.setRowRef(id)}>
                <ActionTile
                  title={def.label}
                  lines={metricLines(id)}
                  reorder={{
                    label: def.label,
                    dragging: isDragging,
                    handleProps: drag.handleProps(id),
                  }}
                  enable={{
                    value: true,
                    onValueChange: () => removeTile(id),
                    accessibilityLabel: `Show ${def.label}`,
                  }}
                  dragging={isDragging}
                  dragOver={isDragOver}
                />
              </View>
            );
          })}
        </View>
      </SettingsSection>

      <SettingsSection
        title="Available"
        hint={atLimit ? `${MAX_TILES} metrics shown. Turn one off to add another.` : undefined}>
        <View style={styles.list}>
          {offIds.map((id) => {
            const def = getMetricDef(id);
            return (
              <ActionTile
                key={id}
                title={def.label}
                lines={metricLines(id)}
                spacer
                enable={{
                  value: false,
                  disabled: atLimit,
                  onValueChange: () => addTile(id),
                  accessibilityLabel: `Show ${def.label}`,
                }}
              />
            );
          })}
        </View>
      </SettingsSection>

      <Button
        mode="outlined"
        textColor={theme.colors.onSurface}
        onPress={resetLayout}
        style={styles.reset}>
        Reset to defaults
      </Button>
    </View>
  );
}

const styles = StyleSheet.create({
  intro: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    marginHorizontal: space.md,
    marginBottom: space.lg,
  },
  introText: {
    flex: 1,
    lineHeight: 20,
  },
  counter: {
    flexShrink: 0,
  },
  empty: {
    marginHorizontal: space.md,
    marginBottom: space.sm,
  },
  list: {
    gap: space.sm,
    marginHorizontal: space.md,
  },
  reset: {
    alignSelf: 'flex-start',
    marginHorizontal: space.md,
  },
});
