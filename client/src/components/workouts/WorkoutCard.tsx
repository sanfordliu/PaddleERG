import { StyleSheet } from 'react-native';
import { ActionTile } from '@/src/components/ActionTile';

/** Plan tile. Only the play button starts the next workout, and only with an erg. */
export function PlanWorkoutTile({
  name,
  lines,
  highlight = false,
  canStart = false,
  onStart,
}: {
  name: string;
  lines: string[];
  highlight?: boolean;
  canStart?: boolean;
  onStart?: () => void;
}) {
  return (
    <ActionTile
      title={name}
      lines={lines}
      highlight={highlight}
      start={onStart ? { onPress: onStart, canStart } : undefined}
    />
  );
}

/** Library row: tap the body to open, play to start. Start stays off until the erg is connected. */
export function LibraryWorkoutCard({
  name,
  lines,
  wide,
  canStart,
  onStart,
  onOpen,
}: {
  name: string;
  lines: string[];
  wide: boolean;
  canStart: boolean;
  onStart: () => void;
  onOpen?: () => void;
}) {
  return (
    <ActionTile
      title={name}
      lines={lines}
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
