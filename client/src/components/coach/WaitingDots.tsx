import { useEffect, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';

/** Three pulsing dots shown in the assistant bubble while a reply is in progress. */
export function WaitingDots({ color }: { color: string }) {
  const [dots] = useState(() => [
    new Animated.Value(0.28),
    new Animated.Value(0.28),
    new Animated.Value(0.28),
  ]);

  useEffect(() => {
    const loops = dots.map((dot, index) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(index * 160),
          Animated.timing(dot, { toValue: 1, duration: 280, useNativeDriver: false }),
          Animated.timing(dot, { toValue: 0.28, duration: 280, useNativeDriver: false }),
          Animated.delay((2 - index) * 160),
        ])
      )
    );
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [dots]);

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel="Waiting for a reply"
      style={styles.row}>
      {dots.map((opacity, index) => (
        <Animated.View key={index} style={[styles.dot, { backgroundColor: color, opacity }]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 22,
    paddingVertical: 2,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
});
