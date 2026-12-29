import { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, View, type View as RNView } from 'react-native';
import { Button, Chip, Portal, Text, useTheme } from 'react-native-paper';
import { ActionTile } from '@/src/components/ActionTile';
import { SettingsSection } from '@/src/components/settings/SettingsSection';
import { METRIC_CATALOG, getMetricDef, type MetricId } from '@/src/metrics/catalog';
import { MAX_TILES, useLayoutStore } from '@/src/store/layoutStore';
import { space } from '@/src/theme';

type RowHost = RNView & {
  getBoundingClientRect?: () => DOMRect;
};

type DragPreview = {
  id: MetricId;
  width: number;
  height: number;
  x: number;
  y: number;
};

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

  const [dragId, setDragId] = useState<MetricId | null>(null);
  const [overId, setOverId] = useState<MetricId | null>(null);
  const [preview, setPreview] = useState<DragPreview | null>(null);

  const dragIdRef = useRef<MetricId | null>(null);
  const grabOffsetRef = useRef({ x: 0, y: 0 });
  const rowRefs = useRef<Partial<Record<MetricId, RowHost | null>>>({});

  const atLimit = tileIds.length >= MAX_TILES;
  const offIds = METRIC_CATALOG.map((m) => m.id).filter((id) => !tileIds.includes(id));

  useEffect(() => {
    if (!dragId || Platform.OS !== 'web') return;

    const moveOnto = (fromId: MetricId, toId: MetricId) => {
      const { tileIds: ids, reorder } = useLayoutStore.getState();
      const from = ids.indexOf(fromId);
      const to = ids.indexOf(toId);
      if (from < 0 || to < 0 || from === to) return;
      reorder(from, to);
    };

    const rowAtPoint = (clientY: number): MetricId | null => {
      for (const id of useLayoutStore.getState().tileIds) {
        const rect = rowRefs.current[id]?.getBoundingClientRect?.();
        if (rect && clientY >= rect.top && clientY <= rect.bottom) return id;
      }
      return null;
    };

    const clearDrag = () => {
      dragIdRef.current = null;
      setDragId(null);
      setOverId(null);
      setPreview(null);
    };

    const onMove = (e: PointerEvent) => {
      const from = dragIdRef.current;
      if (!from) return;
      e.preventDefault();
      const { x: ox, y: oy } = grabOffsetRef.current;
      setPreview((prev) =>
        prev ? { ...prev, x: e.clientX - ox, y: e.clientY - oy } : prev
      );
      const target = rowAtPoint(e.clientY);
      if (!target || target === from) {
        setOverId(null);
        return;
      }
      setOverId(target);
      moveOnto(from, target);
    };

    const onUp = () => clearDrag();

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [dragId]);

  const startDrag = (
    id: MetricId,
    e: {
      preventDefault?: () => void;
      button?: number;
      nativeEvent: { clientX?: number; clientY?: number; pointerId?: number; button?: number };
      currentTarget: unknown;
    }
  ) => {
    if (Platform.OS !== 'web') return;
    const button = e.button ?? e.nativeEvent.button;
    if (typeof button === 'number' && button !== 0) return;
    e.preventDefault?.();
    const native = e.nativeEvent;
    const target = e.currentTarget as {
      setPointerCapture?: (pointerId: number) => void;
    };
    const rect = rowRefs.current[id]?.getBoundingClientRect?.();
    if (!rect) return;
    if (native.pointerId != null) target.setPointerCapture?.(native.pointerId);
    const clientX = native.clientX ?? rect.left;
    const clientY = native.clientY ?? rect.top;
    grabOffsetRef.current = { x: clientX - rect.left, y: clientY - rect.top };
    dragIdRef.current = id;
    setDragId(id);
    setOverId(null);
    setPreview({
      id,
      width: rect.width,
      height: rect.height,
      x: rect.left,
      y: rect.top,
    });
  };

  const previewDef = preview ? getMetricDef(preview.id) : null;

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
            const isDragging = dragId === id;
            const isDragOver = overId === id && dragId !== id;
            return (
              <View
                key={id}
                ref={(node) => {
                  rowRefs.current[id] = node as RowHost | null;
                }}>
                <ActionTile
                  title={def.label}
                  lines={metricLines(id)}
                  reorder={{
                    label: def.label,
                    dragging: isDragging,
                    handleProps: {
                      onPointerDown: (e) => startDrag(id, e),
                    },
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

      {preview && previewDef && Platform.OS === 'web' ? (
        <Portal>
          <View
            pointerEvents="none"
            style={[
              styles.preview,
              {
                left: preview.x,
                top: preview.y,
                width: preview.width,
                height: preview.height,
              },
            ]}>
            <ActionTile
              title={previewDef.label}
              lines={metricLines(preview.id)}
              reorder={{ label: previewDef.label, dragging: true }}
              enable={{ value: true, onValueChange: () => undefined }}
            />
          </View>
        </Portal>
      ) : null}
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
  preview: {
    position: 'absolute',
    zIndex: 3000,
    opacity: 0.96,
    elevation: 12,
    ...(Platform.OS === 'web'
      ? ({
          position: 'fixed',
          boxShadow: '0 10px 28px rgba(0,0,0,0.4)',
          pointerEvents: 'none',
        } as object)
      : null),
  },
});
