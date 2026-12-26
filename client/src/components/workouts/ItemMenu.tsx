import { useState } from 'react';
import { IconButton, Menu } from 'react-native-paper';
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
