import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, IconButton, Menu, useTheme } from 'react-native-paper';
import { space } from '@/src/theme';
import type { ItemAction } from '@/src/workouts/draft';

interface Props {
  label: string;
  isFirst: boolean;
  isLast: boolean;
  onAction: (action: ItemAction) => void;
  /** Shown only for a single step, which can become a repeat. */
  onRepeat?: () => void;
}

/** Move, copy and delete actions for a step or repeat. */
export function ItemMenu({ label, isFirst, isLast, onAction, onRepeat }: Props) {
  const [open, setOpen] = useState(false);
  const run = (action: () => void) => () => {
    setOpen(false);
    action();
  };
  return (
    <Menu
      visible={open}
      onDismiss={() => setOpen(false)}
      anchorPosition="bottom"
      anchor={
        <IconButton
          icon="dots-vertical"
          size={22}
          style={{ margin: 0 }}
          accessibilityLabel={`Actions for ${label}`}
          onPress={() => setOpen(true)}
        />
      }>
      <Menu.Item
        leadingIcon="arrow-up"
        title="Move up"
        disabled={isFirst}
        onPress={run(() => onAction('up'))}
      />
      <Menu.Item
        leadingIcon="arrow-down"
        title="Move down"
        disabled={isLast}
        onPress={run(() => onAction('down'))}
      />
      {onRepeat ? (
        <Menu.Item leadingIcon="repeat" title="Repeat this step" onPress={run(onRepeat)} />
      ) : null}
      <Menu.Item
        leadingIcon="content-copy"
        title="Duplicate"
        onPress={run(() => onAction('duplicate'))}
      />
      <Menu.Item
        leadingIcon="delete-outline"
        title="Delete"
        onPress={run(() => onAction('delete'))}
      />
    </Menu>
  );
}

/** Same actions as the overflow menu, shown as buttons at the bottom of an open step. */
export function ItemActions({ label, isFirst, isLast, onAction, onRepeat }: Props) {
  const theme = useTheme();
  return (
    <View style={styles.actions}>
      <Button
        compact
        mode="outlined"
        icon="arrow-up"
        disabled={isFirst}
        accessibilityLabel={`Move up ${label}`}
        onPress={() => onAction('up')}>
        Move up
      </Button>
      <Button
        compact
        mode="outlined"
        icon="arrow-down"
        disabled={isLast}
        accessibilityLabel={`Move down ${label}`}
        onPress={() => onAction('down')}>
        Move down
      </Button>
      {onRepeat ? (
        <Button
          compact
          mode="outlined"
          icon="repeat"
          accessibilityLabel={`Repeat ${label}`}
          onPress={onRepeat}>
          Repeat this step
        </Button>
      ) : null}
      <Button
        compact
        mode="outlined"
        icon="content-copy"
        accessibilityLabel={`Duplicate ${label}`}
        onPress={() => onAction('duplicate')}>
        Duplicate
      </Button>
      <Button
        compact
        mode="outlined"
        icon="delete-outline"
        textColor={theme.colors.error}
        accessibilityLabel={`Delete ${label}`}
        onPress={() => onAction('delete')}>
        Delete
      </Button>
    </View>
  );
}

const styles = StyleSheet.create({
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
    paddingTop: space.xs,
  },
});
