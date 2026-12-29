import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Switch, View, type ViewProps } from 'react-native';
import { Button, IconButton, Text, useTheme } from 'react-native-paper';
import { DragHandle } from '@/src/components/workouts/DragHandle';
import { space } from '@/src/theme';

export type ActionTileActivate = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
};

export type ActionTileStart = {
  onPress: () => void;
  canStart?: boolean;
  disabled?: boolean;
};

export type ActionTileEnable = {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
};

export type ActionTileReorder = {
  label: string;
  dragging?: boolean;
  handleProps?: ViewProps;
};

interface Props {
  title: string;
  lines?: string[];
  badge?: string;
  highlight?: boolean;
  onPress?: () => void;
  pressLabel?: string;
  onEdit?: () => void;
  editDisabled?: boolean;
  onDelete?: () => void;
  deleteDisabled?: boolean;
  reorder?: ActionTileReorder;
  activate?: ActionTileActivate;
  start?: ActionTileStart;
  enable?: ActionTileEnable;
  footer?: ReactNode;
}

/** Shared list tile. Each usage turns on the actions it needs. */
export function ActionTile({
  title,
  lines = [],
  badge,
  highlight = false,
  onPress,
  pressLabel,
  onEdit,
  editDisabled = false,
  onDelete,
  deleteDisabled = false,
  reorder,
  activate,
  start,
  enable,
  footer,
}: Props) {
  const theme = useTheme();
  const body = (
    <View style={styles.body}>
      <View style={styles.titleRow}>
        {badge ? (
          <Text
            variant="labelSmall"
            style={[styles.badge, { color: theme.colors.onPrimary, backgroundColor: theme.colors.primary }]}>
            {badge}
          </Text>
        ) : null}
        <Text variant="titleSmall" style={[styles.title, { color: theme.colors.onSurface }]}>
          {title}
        </Text>
      </View>
      {lines.map((line) => (
        <Text key={line} variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          {line}
        </Text>
      ))}
    </View>
  );

  return (
    <View
      style={[
        styles.tile,
        {
          backgroundColor: highlight ? theme.colors.primaryContainer : theme.colors.surface,
          borderColor: highlight ? theme.colors.primary : theme.colors.outlineVariant,
        },
      ]}>
      <View style={styles.row}>
        {reorder ? (
          <DragHandle label={reorder.label} dragging={reorder.dragging} {...reorder.handleProps} />
        ) : null}
        {onPress ? (
          <Pressable
            onPress={onPress}
            accessibilityRole="button"
            accessibilityLabel={pressLabel ?? title}
            style={styles.press}>
            {body}
          </Pressable>
        ) : (
          <View style={styles.press}>{body}</View>
        )}
        {onEdit ? (
          <IconButton
            icon="pencil-outline"
            size={20}
            disabled={editDisabled}
            accessibilityLabel={`Edit ${title}`}
            onPress={onEdit}
          />
        ) : null}
        {onDelete ? (
          <IconButton
            icon="delete-outline"
            size={20}
            iconColor={theme.colors.error}
            disabled={deleteDisabled}
            accessibilityLabel={`Delete ${title}`}
            onPress={onDelete}
          />
        ) : null}
        {start ? (
          <IconButton
            icon="play"
            mode="contained"
            size={22}
            containerColor={
              start.canStart === false ? theme.colors.secondaryContainer : theme.colors.primary
            }
            iconColor={start.canStart === false ? theme.colors.onSurfaceVariant : theme.colors.onPrimary}
            disabled={start.disabled || start.canStart === false}
            accessibilityLabel={`Start ${title}`}
            onPress={start.onPress}
          />
        ) : null}
        {enable ? (
          <Switch
            value={enable.value}
            onValueChange={enable.onValueChange}
            disabled={enable.disabled}
            accessibilityLabel={enable.accessibilityLabel ?? `Enable ${title}`}
          />
        ) : null}
      </View>
      {activate ? (
        <Button
          mode="text"
          compact
          onPress={activate.onPress}
          disabled={activate.disabled}
          style={styles.activate}>
          {activate.label}
        </Button>
      ) : null}
      {footer}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: space.sm,
    paddingHorizontal: space.sm,
    gap: space.xs,
  },
  row: { flexDirection: 'row', alignItems: 'center' },
  press: { flex: 1, minWidth: 0 },
  body: { paddingVertical: space.xs, paddingHorizontal: space.sm, gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  title: { flex: 1, fontWeight: '700' },
  badge: {
    overflow: 'hidden',
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 2,
    fontWeight: '700',
  },
  activate: { alignSelf: 'flex-start' },
});
