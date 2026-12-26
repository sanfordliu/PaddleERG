import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { IconButton, useTheme } from 'react-native-paper';
import { space } from '@/src/theme';

interface Props {
  label: string;
  value: number;
  min: number;
  max: number;
  /** Amount the buttons change the value by. They land on whole multiples of it. */
  step: number;
  format: (value: number) => string;
  parse: (text: string) => number | null;
  onChange: (value: number) => void;
  compact?: boolean;
}

/** Minus and plus buttons around a value that can also be typed. */
export function NumberStepper({
  label,
  value,
  min,
  max,
  step,
  format,
  parse,
  onChange,
  compact = false,
}: Props) {
  const theme = useTheme();
  const [typed, setTyped] = useState<string | null>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));

  const commit = () => {
    const parsed = typed == null ? null : parse(typed);
    setTyped(null);
    if (parsed != null) onChange(clamp(Math.round(parsed)));
  };

  return (
    <View style={[styles.row, compact ? styles.rowCompact : null]}>
      <IconButton
        icon="minus"
        mode="contained-tonal"
        size={compact ? 20 : 24}
        style={styles.button}
        containerColor={theme.colors.outline}
        iconColor={theme.colors.onSurface}
        disabled={value <= min}
        accessibilityLabel={`Less, ${label}`}
        onPress={() => onChange(clamp((Math.ceil(value / step) - 1) * step))}
      />
      <TextInput
        value={typed ?? format(value)}
        onChangeText={setTyped}
        onFocus={() => setTyped(format(value))}
        onBlur={commit}
        onSubmitEditing={commit}
        selectTextOnFocus
        accessibilityLabel={label}
        style={[
          styles.input,
          compact ? styles.inputCompact : null,
          { color: theme.colors.onSurface, borderColor: theme.colors.outline },
        ]}
      />
      <IconButton
        icon="plus"
        mode="contained-tonal"
        size={compact ? 20 : 24}
        style={styles.button}
        containerColor={theme.colors.outline}
        iconColor={theme.colors.onSurface}
        disabled={value >= max}
        accessibilityLabel={`More, ${label}`}
        onPress={() => onChange(clamp((Math.floor(value / step) + 1) * step))}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.md,
  },
  rowCompact: { gap: space.xs },
  button: { margin: 0 },
  input: {
    width: 136,
    minHeight: 44,
    borderBottomWidth: 1,
    textAlign: 'center',
    fontSize: 24,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  inputCompact: { width: 60, fontSize: 22 },
});
