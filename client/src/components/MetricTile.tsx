import { useState } from 'react';
import { LayoutChangeEvent, Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Icon, Surface, Text, useTheme } from 'react-native-paper';
import { fitFontSize } from '@/src/components/fitText';
import type { MetricDef } from '@/src/metrics/catalog';
import type { LiveMetrics } from '@/src/ble/types';
import { resolveMaxHr } from '@/src/metrics/bandDefaults';
import {
  evaluateHrZone,
  evaluateTarget,
  isTargetMetricId,
  type HrZone,
  type TargetResult,
} from '@/src/metrics/bands';
import { effectiveTarget, useCoachingTargets } from '@/src/account/coachingTargets';
import { useAthleteStore } from '@/src/store/athleteStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import { accents } from '@/src/theme';
import type { StepTarget } from '@/src/workouts/core/format';
import { targetLabel } from '@/src/workouts/core/labels';
import { stepTargetApplies, stepTargetValue } from '@/src/workouts/stepTiles';
import { targetStatus } from '@/src/workouts/targetStatus';

interface Props {
  def: MetricDef;
  metrics: LiveMetrics;
  controlSize?: number;
  /** Marks a tile the current coached step is using. */
  highlighted?: boolean;
  /** Current step target, used to colour matching pace, power or stroke-rate tiles. */
  stepTarget?: StepTarget | null;
}

const ZONE_TINT: Record<HrZone, string> = {
  1: accents.zone1,
  2: accents.zone2,
  3: accents.zone3,
  4: accents.zone4,
  5: accents.zone5,
};

function targetTint(result: TargetResult): string {
  if (result.side === 'in') return accents.targetIn;
  if (result.side === 'under') return result.far ? accents.targetUnderFar : accents.targetUnderNear;
  return result.far ? accents.targetOverFar : accents.targetOverNear;
}

function coachingTint(side: 'in' | 'under' | 'over', far: boolean): string {
  if (side === 'in') return accents.targetIn;
  if (side === 'under') return far ? accents.targetUnderFar : accents.targetUnderNear;
  return far ? accents.targetOverFar : accents.targetOverNear;
}

function chromeTypeScale(width: number, height: number, tileHeight = 0) {
  const cols = width < height ? 2 : width < 900 ? 2 : 3;
  const rows = Math.ceil(6 / cols);
  const cellH = tileHeight > 0 ? tileHeight : (height - 100) / rows;
  const label = Math.round(Math.min(42, Math.max(16, cellH * 0.09)));
  const unit = Math.round(Math.min(36, Math.max(14, cellH * 0.075)));
  const control = Math.round(Math.min(56, Math.max(32, cellH * 0.12)));
  return { label, unit, control };
}

export function MetricTile({ def, metrics, highlighted = false, stepTarget = null }: Props) {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const rawValue = def.getValue(metrics);
  const display = def.format(rawValue);
  const targetConfig = useAthleteStore((s) =>
    isTargetMetricId(def.id) ? s.bands[def.id] : undefined
  );
  const sportType = useStravaStore((s) => s.sportType);
  const threshold = useTrainingStore((s) => s.bands[sportType]?.value);
  const derived = useCoachingTargets();
  const measuredMaxHr = useTrainingStore((s) => s.bands.maxHr);
  const hrZones = useAthleteStore((s) => s.hrZones);
  const birthYear = useAthleteStore((s) => s.profile.birthYear);

  const coaching = stepTargetApplies(def.id, stepTarget) ? stepTarget : null;
  const coachingValue = coaching ? stepTargetValue(def.id, coaching, metrics) : undefined;
  const coachingStatus =
    coaching && coachingValue != null ? targetStatus(coaching, coachingValue) : null;
  const target = coaching
    ? null
    : isTargetMetricId(def.id)
      ? evaluateTarget(
          rawValue,
          targetConfig && effectiveTarget(targetConfig, def.id, threshold, derived),
          def.id
        )
      : null;
  const zone =
    def.id === 'heartRate'
      ? evaluateHrZone(rawValue, hrZones, resolveMaxHr(hrZones, birthYear, measuredMaxHr))
      : null;
  const background = coachingStatus
    ? coachingTint(coachingStatus.side, coachingStatus.far)
    : zone
      ? ZONE_TINT[zone]
      : target
        ? targetTint(target)
        : theme.colors.surface;
  const offTarget = coachingStatus ?? target;

  const [tileHeight, setTileHeight] = useState(0);
  const chrome = chromeTypeScale(width, height, tileHeight);
  const [valueBox, setValueBox] = useState({ width: 0, height: 0 });
  const valueFont = fitFontSize(display, valueBox.width, valueBox.height);
  const compactTile = tileHeight > 0 && tileHeight < 180;

  const onTileLayout = (e: LayoutChangeEvent) => {
    const next = e.nativeEvent.layout.height;
    if (Math.abs(next - tileHeight) > 1) setTileHeight(next);
  };

  const onValueLayout = (e: LayoutChangeEvent) => {
    const { width: w, height: h } = e.nativeEvent.layout;
    if (Math.abs(w - valueBox.width) > 1 || Math.abs(h - valueBox.height) > 1) {
      setValueBox({ width: w, height: h });
    }
  };

  return (
    <Surface
      accessible
      accessibilityLabel={
        highlighted ? `${def.label}, in use for this step` : def.label
      }
      onLayout={onTileLayout}
      style={[
        styles.tile,
        {
          backgroundColor: background,
          borderColor: highlighted ? theme.colors.secondary : theme.colors.outlineVariant,
          borderStyle: 'solid',
          borderWidth: highlighted ? 3 : 1,
          paddingTop: compactTile ? 8 : highlighted ? 14 : 16,
          paddingBottom: compactTile ? 8 : 16,
          paddingHorizontal: compactTile ? 10 : 16,
        },
      ]}
      elevation={1}
      mode="flat">
      <View style={styles.header}>
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          style={[
            styles.label,
            {
              color: highlighted ? theme.colors.onSurface : theme.colors.onSurfaceVariant,
              fontSize: chrome.label,
              lineHeight: Math.round(chrome.label * 1.2),
            },
          ]}>
          {def.label}
        </Text>
        {zone ? (
          <View
            accessibilityLabel={`Heart rate zone ${zone}`}
            style={[styles.zoneChip, { borderColor: theme.colors.onSurfaceVariant }]}>
            <Text
              style={{
                color: theme.colors.onSurface,
                fontSize: Math.round(chrome.label * 0.8),
                lineHeight: Math.round(chrome.label * 1.05),
                fontWeight: '700',
              }}>
              {`Z${zone}`}
            </Text>
          </View>
        ) : null}
        {offTarget && offTarget.side !== 'in' ? (
          <View
            accessible
            accessibilityLabel={
              offTarget.side === 'over' ? 'Above target, ease off' : 'Below target, push harder'
            }>
            <Icon
              source={offTarget.side === 'over' ? 'arrow-up-bold' : 'arrow-down-bold'}
              size={Math.round(chrome.label * 1.3)}
              color={theme.colors.onSurface}
            />
          </View>
        ) : null}
      </View>

      <View style={styles.valueWrap} onLayout={onValueLayout}>
        <Text
          numberOfLines={1}
          style={[
            styles.valueText,
            {
              color: theme.colors.onSurface,
              fontSize: valueFont,
              lineHeight: Math.round(valueFont * 1.05),
            },
          ]}>
          {display}
        </Text>
      </View>

      <Text
        numberOfLines={1}
        style={[
          styles.unit,
          {
            color: theme.colors.onSurface,
            fontSize: chrome.unit,
            lineHeight: Math.round(chrome.unit * 1.2),
            opacity: coaching || def.unit ? 1 : 0,
          },
        ]}>
        {coaching ? `Target ${targetLabel(coaching)}` : def.unit || ' '}
      </Text>
    </Surface>
  );
}

const styles = StyleSheet.create({
  tile: {
    flex: 1,
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: 16,
    justifyContent: 'space-between',
    borderWidth: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexShrink: 0,
  },
  label: { fontWeight: '600', flexShrink: 1 },
  zoneChip: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  valueWrap: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'flex-start',
    minHeight: 0,
    width: '100%',
    overflow: 'hidden',
  },
  valueText: {
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    ...(Platform.OS === 'web'
      ? ({ whiteSpace: 'nowrap', textOverflow: 'clip', overflow: 'hidden' } as object)
      : null),
  },
  unit: { fontWeight: '500', alignSelf: 'flex-start', flexShrink: 0 },
});
