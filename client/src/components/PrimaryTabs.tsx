import { useEffect, useRef, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';
import { Text, TouchableRipple, useTheme } from 'react-native-paper';

export interface PrimaryTab<T extends string> {
  key: T;
  label: string;
}

interface Props<T extends string> {
  tabs: readonly PrimaryTab<T>[];
  value: T;
  onChange: (key: T) => void;
  /** Equal segments that fill the row. Off when labels should keep their own width. */
  equal?: boolean;
}

const PEEK = 52;
const TRACK_PAD = 4;

/**
 * Segmented tabs. Equal Home labels fill the track. Longer rows scroll
 * sideways, keep the selected tab in view, and leave a peek of the next label.
 */
export function PrimaryTabs<T extends string>({ tabs, value, onChange, equal = false }: Props<T>) {
  const theme = useTheme();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const layouts = useRef<Partial<Record<T, { x: number; width: number }>>>({});
  const [viewport, setViewport] = useState(0);
  const [content, setContent] = useState(0);
  const [offset, setOffset] = useState(0);
  const overflow = !equal && content > viewport + 1;
  const canLeft = overflow && offset > 2;
  const canRight = overflow && offset + viewport < content - 2;

  const reveal = (animated: boolean) => {
    if (equal) return;
    const tab = layouts.current[value];
    if (!tab || viewport <= 0) return;
    const max = Math.max(0, content - viewport);
    let next = offset;
    if (tab.x < offset + PEEK) next = tab.x - PEEK;
    else if (tab.x + tab.width > offset + viewport - PEEK) next = tab.x + tab.width - viewport + PEEK;
    next = Math.max(0, Math.min(max, next));
    if (Math.abs(next - offset) < 1) return;
    scrollRef.current?.scrollTo({ x: next, animated });
    setOffset(next);
  };

  useEffect(() => {
    reveal(true);
    // Reveal after the selected tab or the measured row changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, viewport, content, equal]);

  const onTabLayout = (key: T, event: LayoutChangeEvent) => {
    const { x, width } = event.nativeEvent.layout;
    layouts.current[key] = { x, width };
    if (key === value) reveal(false);
  };

  const tabsRow = tabs.map((tab) => {
    const active = tab.key === value;
    return (
      <TouchableRipple
        key={tab.key}
        accessibilityRole="tab"
        accessibilityState={{ selected: active }}
        accessibilityLabel={tab.label}
        onPress={() => onChange(tab.key)}
        onLayout={(event) => onTabLayout(tab.key, event)}
        style={[
          styles.tab,
          equal ? styles.tabEqual : styles.tabFit,
          active ? { backgroundColor: theme.colors.primary } : null,
        ]}>
        <Text
          variant="titleSmall"
          numberOfLines={1}
          style={[
            styles.label,
            { color: active ? theme.colors.onPrimary : theme.colors.onSurfaceVariant },
          ]}>
          {tab.label}
        </Text>
      </TouchableRipple>
    );
  });

  return (
    <View
      accessibilityRole="tablist"
      style={[styles.track, { backgroundColor: theme.colors.surfaceVariant }]}>
      {equal ? (
        <View style={styles.equalRow}>{tabsRow}</View>
      ) : (
        <View style={styles.scrollWrap}>
          <ScrollView
            ref={scrollRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            onLayout={(event) => setViewport(event.nativeEvent.layout.width)}
            onContentSizeChange={(width) => setContent(width)}
            onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) =>
              setOffset(event.nativeEvent.contentOffset.x)
            }
            scrollEventThrottle={16}
            contentContainerStyle={styles.scrollContent}>
            {tabsRow}
          </ScrollView>
          {canLeft ? (
            <View
              pointerEvents="none"
              style={[
                styles.fade,
                styles.fadeLeft,
                {
                  backgroundImage: `linear-gradient(to right, ${theme.colors.surfaceVariant}, transparent)`,
                },
              ]}
            />
          ) : null}
          {canRight ? (
            <View
              pointerEvents="none"
              style={[
                styles.fade,
                styles.fadeRight,
                {
                  backgroundImage: `linear-gradient(to left, ${theme.colors.surfaceVariant}, transparent)`,
                },
              ]}
            />
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    borderRadius: 22,
    padding: TRACK_PAD,
  },
  equalRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  scrollWrap: {
    position: 'relative',
  },
  scrollContent: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 2,
  },
  tab: {
    minHeight: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  tabEqual: {
    flex: 1,
  },
  tabFit: {
    paddingHorizontal: 8,
  },
  label: {
    fontWeight: '600',
    textAlign: 'center',
    paddingVertical: 8,
  },
  fade: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 28,
  },
  fadeLeft: { left: 0 },
  fadeRight: { right: 0 },
});
