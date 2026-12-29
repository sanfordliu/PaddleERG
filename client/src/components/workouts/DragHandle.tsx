import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { Icon, useTheme } from 'react-native-paper';

export const DRAG_HANDLE_SIZE = 40;

interface Props extends ViewProps {
  label: string;
  dragging?: boolean;
}

/** Grip used to drag a Display metric, editor step, or repeat into a new place. */
export function DragHandle({ label, dragging = false, style, ...rest }: Props) {
  const theme = useTheme();
  return (
    <View
      {...rest}
      accessibilityRole="adjustable"
      accessibilityLabel={`Drag to reorder ${label}`}
      style={[styles.handle, Platform.OS === 'web' ? styles.handleWeb : null, style]}>
      <Icon
        source="drag"
        size={22}
        color={dragging ? theme.colors.secondary : theme.colors.onSurfaceVariant}
      />
    </View>
  );
}

/** Matches the drag handle so titles line up with reorderable rows. */
export function DragSpacer() {
  return <View style={styles.handle} />;
}

const styles = StyleSheet.create({
  handle: {
    justifyContent: 'center',
    alignItems: 'center',
    width: DRAG_HANDLE_SIZE,
    height: DRAG_HANDLE_SIZE,
  },
  handleWeb: {
    ...(Platform.OS === 'web'
      ? ({ cursor: 'grab', userSelect: 'none', touchAction: 'none' } as object)
      : null),
  },
});
