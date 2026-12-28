import { StyleSheet, View } from 'react-native';
import { IconButton, Text, TouchableRipple, useTheme } from 'react-native-paper';
import { space } from '@/src/theme';

function CardBody({ name, lines }: { name: string; lines: string[] }) {
  const theme = useTheme();
  return (
    <View style={styles.cardTextInner}>
      <Text variant="titleMedium" style={styles.name}>
        {name}
      </Text>
      {lines.map((line) => (
        <Text key={line} variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          {line}
        </Text>
      ))}
    </View>
  );
}

/** Plan tile. The next workout starts when the tile is tapped, and only with an erg. */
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
  const theme = useTheme();
  const body = <CardBody name={name} lines={lines} />;
  return (
    <View
      style={[
        styles.card,
        styles.planCard,
        {
          backgroundColor: highlight ? theme.colors.primaryContainer : theme.colors.surface,
          borderColor: highlight ? theme.colors.primary : theme.colors.outlineVariant,
        },
      ]}>
      {onStart ? (
        <TouchableRipple
          style={styles.cardText}
          accessibilityRole="button"
          accessibilityLabel={`Start ${name}`}
          accessibilityState={{ disabled: !canStart }}
          disabled={!canStart}
          onPress={onStart}>
          {body}
        </TouchableRipple>
      ) : (
        <View style={styles.cardText}>{body}</View>
      )}
    </View>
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
  const theme = useTheme();
  const body = <CardBody name={name} lines={lines} />;
  return (
    <View
      style={[
        styles.card,
        wide ? styles.cardWide : null,
        { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
      ]}>
      {onOpen ? (
        <TouchableRipple
          style={styles.cardText}
          accessibilityRole="button"
          accessibilityLabel={`Edit ${name}`}
          onPress={onOpen}>
          {body}
        </TouchableRipple>
      ) : (
        <View style={styles.cardText}>{body}</View>
      )}
      <IconButton
        icon="play"
        mode="contained"
        size={22}
        containerColor={canStart ? theme.colors.primary : theme.colors.secondaryContainer}
        iconColor={canStart ? theme.colors.onPrimary : theme.colors.onSurfaceVariant}
        disabled={!canStart}
        accessibilityLabel={`Start ${name}`}
        onPress={onStart}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 16,
    overflow: 'hidden',
    paddingRight: space.sm,
  },
  planCard: { paddingRight: 0 },
  cardWide: { width: '48.5%' },
  cardText: { flex: 1 },
  cardTextInner: { paddingVertical: space.md, paddingHorizontal: space.lg, gap: 2 },
  name: { fontWeight: '700' },
});
