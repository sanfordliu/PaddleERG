import { StyleSheet } from 'react-native';
import { ActionTile } from '@/src/components/ActionTile';

/** Plan tile. Only the play button starts the next workout. */
export function PlanWorkoutTile({
  name,
  lines,
  highlight = false,
  canStart = false,
  notice,
  onStart,
}: {
  name: string;
  lines: string[];
  highlight?: boolean;
  canStart?: boolean;
  notice?: string;
  onStart?: () => void;
}) {
  return (
    <ActionTile
      title={name}
      lines={lines}
      highlight={highlight}
      notice={notice}
      start={onStart ? { onPress: onStart, canStart } : undefined}
    />
  );
}

/** Library row: tap the body to open, play to start. */
export function LibraryWorkoutCard({
  name,
  lines,
  wide,
  canStart,
  notice,
  onStart,
  onOpen,
}: {
  name: string;
  lines: string[];
  wide: boolean;
  canStart: boolean;
  notice?: string;
  onStart: () => void;
  onOpen?: () => void;
}) {
  return (
    <ActionTile
      title={name}
      lines={lines}
      notice={notice}
      open={Boolean(onOpen)}
      onPress={onOpen}
      pressLabel={onOpen ? `Edit ${name}` : undefined}
      start={{ onPress: onStart, canStart }}
      style={wide ? styles.cardWide : styles.card}
    />
  );
}

const styles = StyleSheet.create({
  card: { width: '100%' },
  cardWide: { width: '48.5%' },
});
