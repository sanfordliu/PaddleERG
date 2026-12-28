import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import { space } from '@/src/theme';

export function SavedPlanOverview({ goal, trainingPlan }: { goal: string; trainingPlan: string }) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  return (
    <View style={styles.container}>
      <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
        Goal
      </Text>
      <Text
        variant="bodyMedium"
        numberOfLines={expanded ? undefined : 3}
        style={{ color: theme.colors.onSurface }}>
        {goal}
      </Text>
      {expanded ? (
        <>
          <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
            Training plan
          </Text>
          <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
            {trainingPlan}
          </Text>
        </>
      ) : null}
      <Button
        mode="text"
        compact
        style={styles.button}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}>
        {expanded ? 'Show less' : 'Show full goal and plan'}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: space.xs },
  button: { alignSelf: 'flex-start' },
});
