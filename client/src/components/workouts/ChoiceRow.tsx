import { StyleSheet, View } from 'react-native';
import { Text, TouchableRipple, useTheme } from 'react-native-paper';

interface Props<T extends string> {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}

/** Equal-width single choice that fits four options on a phone. */
export function ChoiceRow<T extends string>({ label, value, options, onChange }: Props<T>) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={[styles.row, { borderColor: theme.colors.outline }]}>
      {options.map((option, i) => {
        const selected = option.value === value;
        return (
          <TouchableRipple
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={option.label}
            onPress={() => onChange(option.value)}
            style={[
              styles.option,
              i > 0 ? { borderLeftWidth: 1, borderLeftColor: theme.colors.outline } : null,
              selected ? { backgroundColor: theme.colors.primary } : null,
            ]}>
            <Text
              variant="labelLarge"
              numberOfLines={1}
              style={{ color: selected ? theme.colors.onPrimary : theme.colors.onSurface }}>
              {option.label}
            </Text>
          </TouchableRipple>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', borderWidth: 1, borderRadius: 22, overflow: 'hidden' },
  option: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
