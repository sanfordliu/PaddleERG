import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle, type ViewProps } from 'react-native';
import { Button, Icon, IconButton, Switch, Text, useTheme } from 'react-native-paper';
import { DragHandle, DragSpacer } from '@/src/components/workouts/DragHandle';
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

export type ActionTileFigure = {
  key: string;
  label: string;
  value: string;
};

export type ActionTileFigures = {
  items: ActionTileFigure[];
  /** Wide screens keep table columns. Phone stacks labeled figures. */
  wide?: boolean;
};

export type ActionTileLabeledAction = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  destructive?: boolean;
};

interface Props {
  title: string;
  lines?: string[];
  kicker?: string;
  badge?: string;
  highlight?: boolean;
  leading?: ReactNode;
  /** Tap the body to open another screen. */
  open?: boolean;
  onPress?: () => void;
  pressLabel?: string;
  /** Tap the body to expand an in-place editor. */
  expand?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  edit?: boolean;
  onEdit?: () => void;
  editDisabled?: boolean;
  delete?: boolean;
  onDelete?: () => void;
  deleteDisabled?: boolean;
  deleteLabel?: string;
  reorder?: ActionTileReorder;
  /** Keep titles aligned with reorderable rows in the same list. */
  spacer?: boolean;
  activate?: ActionTileActivate;
  start?: ActionTileStart;
  /** Blocked-start notice, such as “ERG required” or “HR required”. */
  notice?: string;
  enable?: ActionTileEnable;
  menu?: ReactNode;
  chevron?: boolean;
  figures?: ActionTileFigures;
  labeledAction?: ActionTileLabeledAction;
  trailing?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  dragging?: boolean;
  dragOver?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** Shared list tile. Each usage turns on the actions it needs. */
export function ActionTile({
  title,
  lines = [],
  kicker,
  badge,
  highlight = false,
  leading,
  open = false,
  onPress,
  pressLabel,
  expand = false,
  expanded = false,
  onToggle,
  edit = false,
  onEdit,
  editDisabled = false,
  delete: showDelete = false,
  onDelete,
  deleteDisabled = false,
  deleteLabel,
  reorder,
  spacer = false,
  activate,
  start,
  notice,
  enable,
  menu,
  chevron = false,
  figures,
  labeledAction,
  trailing,
  children,
  footer,
  dragging = false,
  dragOver = false,
  style,
}: Props) {
  const theme = useTheme();
  const canOpen = Boolean(onPress) && (open || !expand);
  const canExpand = expand && Boolean(onToggle);
  const bodyPress = canExpand ? onToggle : canOpen ? onPress : undefined;
  const showEdit = Boolean(onEdit) && (edit || onEdit != null);
  const showDeleteAction = Boolean(onDelete) && (showDelete || onDelete != null);
  const wideFigures = Boolean(figures?.wide);
  const muted = { color: theme.colors.onSurfaceVariant };

  const text = (
    <View style={[styles.body, wideFigures ? styles.wideTitleText : null]}>
      {kicker ? (
        <Text variant="bodySmall" style={muted}>
          {kicker}
        </Text>
      ) : null}
      <View style={styles.titleRow}>
        {badge ? (
          <Text
            variant="labelSmall"
            style={[styles.badge, { color: theme.colors.onPrimary, backgroundColor: theme.colors.primary }]}>
            {badge}
          </Text>
        ) : null}
        <Text
          variant="titleMedium"
          style={[styles.title, { color: theme.colors.onSurface }]}
          numberOfLines={wideFigures ? 1 : undefined}>
          {title}
        </Text>
      </View>
      {lines.map((line) => (
        <Text
          key={line}
          variant="bodySmall"
          numberOfLines={wideFigures ? 1 : undefined}
          style={muted}>
          {line}
        </Text>
      ))}
      {notice ? (
        <View style={styles.notice} accessibilityRole="text" accessibilityLabel={notice}>
          <Icon source="alert" size={14} color={NOTICE_COLOR} />
          <Text variant="labelSmall" style={styles.noticeText}>
            {notice}
          </Text>
        </View>
      ) : null}
    </View>
  );

  const expandIcon = canExpand ? (expanded ? 'chevron-up' : 'chevron-down') : null;
  const showChevron = Boolean(expandIcon) || chevron;
  const chevronIcon = showChevron ? (
    <View style={styles.chevron} pointerEvents="none">
      <Icon
        source={expandIcon ?? 'chevron-right'}
        size={24}
        color={theme.colors.onSurfaceVariant}
      />
    </View>
  ) : null;

  const body = wideFigures && figures ? (
    <View style={styles.wideBody}>
      <View style={styles.wideTitle}>{text}</View>
      {figures.items.map((figure) => (
        <Text key={figure.key} variant="bodyLarge" style={styles.figureCell} numberOfLines={1}>
          {figure.value}
        </Text>
      ))}
      {chevronIcon}
    </View>
  ) : (
    text
  );

  return (
    <View
      style={[
        styles.tile,
        {
          backgroundColor: dragOver
            ? theme.colors.secondaryContainer
            : highlight
              ? theme.colors.primaryContainer
              : theme.colors.surface,
          borderColor: highlight ? theme.colors.primary : theme.colors.outlineVariant,
          opacity: dragging || reorder?.dragging ? 0.4 : 1,
        },
        wideFigures ? styles.tileWide : null,
        style,
      ]}>
      <View style={styles.row}>
        {reorder ? (
          <DragHandle label={reorder.label} dragging={reorder.dragging} {...reorder.handleProps} />
        ) : spacer ? (
          <DragSpacer />
        ) : null}
        {leading ? <View style={styles.leading}>{leading}</View> : null}
        {bodyPress ? (
          <Pressable
            onPress={bodyPress}
            accessibilityRole="button"
            accessibilityState={canExpand ? { expanded } : undefined}
            accessibilityLabel={pressLabel ?? title}
            style={styles.press}>
            {body}
          </Pressable>
        ) : (
          <View style={styles.press}>{body}</View>
        )}
        {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
        {wideFigures ? null : chevronIcon}
        {menu}
        {showEdit ? (
          <IconButton
            icon="pencil-outline"
            size={20}
            disabled={editDisabled}
            accessibilityLabel={`Edit ${title}`}
            onPress={onEdit}
          />
        ) : null}
        {showDeleteAction ? (
          <IconButton
            icon="delete-outline"
            size={20}
            iconColor={theme.colors.error}
            disabled={deleteDisabled}
            accessibilityLabel={deleteLabel ?? `Delete ${title}`}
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
        {labeledAction ? (
          <Button
            mode="text"
            compact
            disabled={labeledAction.disabled}
            textColor={labeledAction.destructive ? theme.colors.error : undefined}
            onPress={labeledAction.onPress}>
            {labeledAction.label}
          </Button>
        ) : null}
      </View>
      {figures && !figures.wide ? (
        <View style={styles.phoneFigures}>
          {figures.items.map((figure) => (
            <View key={figure.key} style={styles.phoneFigure}>
              <Text variant="labelSmall" style={muted}>
                {figure.label}
              </Text>
              <Text variant="titleSmall">{figure.value}</Text>
            </View>
          ))}
        </View>
      ) : null}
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
      {footer ? <View style={styles.footer}>{footer}</View> : null}
      {children ? <View style={styles.children}>{children}</View> : null}
    </View>
  );
}

const NOTICE_COLOR = '#f0b45a';

const styles = StyleSheet.create({
  tile: {
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: space.sm,
    paddingHorizontal: space.sm,
    gap: space.xs,
  },
  tileWide: {
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
  },
  row: { flexDirection: 'row', alignItems: 'center' },
  press: { flex: 1, minWidth: 0 },
  body: { paddingVertical: space.xs, paddingHorizontal: space.sm, gap: 2 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  noticeText: { color: NOTICE_COLOR, fontWeight: '600' },
  wideTitleText: { paddingHorizontal: 0 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  title: { flex: 1, fontWeight: '700' },
  badge: {
    overflow: 'hidden',
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 2,
    fontWeight: '700',
  },
  leading: { justifyContent: 'center', alignItems: 'center', minWidth: 20 },
  trailing: { flexShrink: 0 },
  chevron: { width: 24, alignItems: 'center', justifyContent: 'center' },
  activate: { alignSelf: 'flex-start' },
  footer: { paddingHorizontal: space.sm, paddingBottom: space.sm, gap: space.md },
  children: { gap: space.sm, paddingTop: space.xs },
  wideBody: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  wideTitle: { flex: 2.4, minWidth: 0, paddingHorizontal: 0 },
  figureCell: { flex: 1, textAlign: 'right', fontVariant: ['tabular-nums'] },
  phoneFigures: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: space.lg,
    rowGap: space.xs,
    paddingHorizontal: space.sm,
    paddingBottom: space.xs,
  },
  phoneFigure: { flexGrow: 1 },
});
