import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Icon, Text, TouchableRipple, useTheme } from 'react-native-paper';
import { parseNum, parsePace } from '@/src/components/settings/numberInput';
import { SelectMenu } from '@/src/components/SelectMenu';
import { ChoiceRow } from '@/src/components/workouts/ChoiceRow';
import { NumberStepper } from '@/src/components/workouts/NumberStepper';
import { space } from '@/src/theme';
import {
  WORKOUT_LIMITS,
  type StepEnd,
  type StepEndType,
  type StepTarget,
  type StepTargetType,
} from '@/src/workouts/core/format';
import { endLabel, formatClock, targetLabel } from '@/src/workouts/core/labels';
import { defaultEnd, defaultTarget, setKind, type DraftStep } from '@/src/workouts/draft';

const KINDS = [
  { value: 'paddle', label: 'Paddle' },
  { value: 'rest', label: 'Rest' },
] as const;

const ENDS: readonly { value: StepEndType; label: string }[] = [
  { value: 'time', label: 'Time' },
  { value: 'distance', label: 'Distance' },
  { value: 'strokes', label: 'Strokes' },
  { value: 'manual', label: 'Manual' },
];

const TARGETS: readonly { value: StepTargetType | 'none'; label: string }[] = [
  { value: 'none', label: 'No target' },
  { value: 'pace', label: 'Pace /500m' },
  { value: 'power', label: 'Power' },
  { value: 'strokeRate', label: 'Stroke rate' },
];

/** Accepts "m:ss", "h:mm:ss" or plain seconds. */
function parseDuration(text: string): number | null {
  const hours = text.trim().match(/^(\d+):([0-5]?\d):([0-5]?\d)$/);
  if (hours) return Number(hours[1]) * 3600 + Number(hours[2]) * 60 + Number(hours[3]);
  return parsePace(text);
}

/** Reads the number from text such as "500 m" or "1,000". */
const parseAmount = (text: string) => parseNum(text.replace(/[^\d.]/g, ''));

function EndStepper({ end, onChange }: { end: StepEnd; onChange: (end: StepEnd) => void }) {
  switch (end.type) {
    case 'time':
      return (
        <NumberStepper
          label="Time"
          value={end.seconds}
          {...WORKOUT_LIMITS.seconds}
          step={end.seconds < 300 ? 15 : 60}
          format={formatClock}
          parse={parseDuration}
          onChange={(seconds) => onChange({ type: 'time', seconds })}
        />
      );
    case 'distance':
      return (
        <NumberStepper
          label="Distance in metres"
          value={end.meters}
          {...WORKOUT_LIMITS.meters}
          step={end.meters < 1000 ? 50 : 500}
          format={(m) => `${m} m`}
          parse={parseAmount}
          onChange={(meters) => onChange({ type: 'distance', meters })}
        />
      );
    case 'strokes':
      return (
        <NumberStepper
          label="Strokes"
          value={end.count}
          {...WORKOUT_LIMITS.strokes}
          step={5}
          format={String}
          parse={parseAmount}
          onChange={(count) => onChange({ type: 'strokes', count })}
        />
      );
    case 'manual':
      return (
        <Text variant="bodyMedium" style={styles.manual}>
          This step lasts until you tap to move on.
        </Text>
      );
  }
}

function TargetStepper({
  target,
  onChange,
}: {
  target: StepTarget;
  onChange: (target: StepTarget) => void;
}) {
  switch (target.type) {
    case 'pace':
      return (
        <NumberStepper
          label="Target pace per 500 m"
          value={target.secondsPer500m}
          {...WORKOUT_LIMITS.secondsPer500m}
          step={1}
          format={formatClock}
          parse={parsePace}
          onChange={(secondsPer500m) => onChange({ type: 'pace', secondsPer500m })}
        />
      );
    case 'power':
      return (
        <NumberStepper
          label="Target power in watts"
          value={target.watts}
          {...WORKOUT_LIMITS.watts}
          step={5}
          format={(w) => `${w} W`}
          parse={parseAmount}
          onChange={(watts) => onChange({ type: 'power', watts })}
        />
      );
    case 'strokeRate':
      return (
        <NumberStepper
          label="Target strokes per minute"
          value={target.spm}
          {...WORKOUT_LIMITS.spm}
          step={1}
          format={(n) => `${n} SPM`}
          parse={parseAmount}
          onChange={(spm) => onChange({ type: 'strokeRate', spm })}
        />
      );
  }
}

interface Props {
  step: DraftStep;
  open: boolean;
  onToggle: () => void;
  onChange: (step: DraftStep) => void;
  /** Overflow menu on a collapsed step. Hidden while the step is open. */
  menu: ReactNode;
  /** Action buttons shown at the bottom of an open step. */
  actions?: ReactNode;
  dragHandle?: ReactNode;
  dragging?: boolean;
  dragOver?: boolean;
}

/** One step: a summary row that opens to edit how it ends and its target. */
export function StepCard({
  step,
  open,
  onToggle,
  onChange,
  menu,
  actions,
  dragHandle,
  dragging = false,
  dragOver = false,
}: Props) {
  const theme = useTheme();
  const isRest = step.kind === 'rest';
  const kindLabel = isRest ? 'Rest' : 'Paddle';
  const targetText = step.target
    ? `Target ${targetLabel(step.target)}${step.target.type === 'pace' ? ' /500m' : ''}`
    : 'No target';

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: dragOver ? theme.colors.secondaryContainer : theme.colors.surfaceVariant,
          borderLeftColor: isRest ? theme.colors.onSurfaceVariant : theme.colors.secondary,
          opacity: dragging ? 0.4 : 1,
        },
      ]}>
      <View style={styles.header}>
        {dragHandle}
        <TouchableRipple
          onPress={onToggle}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`${kindLabel}, ${endLabel(step.end)}. ${open ? 'Close' : 'Edit'}`}
          style={styles.toggle}>
          <View style={styles.toggleRow}>
            <View style={styles.summary}>
              <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                {kindLabel}
              </Text>
              <Text variant="titleMedium" style={styles.length}>
                {endLabel(step.end)}
              </Text>
              {isRest ? null : <Text variant="bodySmall">{targetText}</Text>}
            </View>
            <Icon
              source={open ? 'chevron-up' : 'chevron-down'}
              size={24}
              color={theme.colors.onSurface}
            />
          </View>
        </TouchableRipple>
        {open ? null : menu}
      </View>

      {open ? (
        <View style={styles.editor}>
          <ChoiceRow
            label="Step type"
            value={step.kind}
            options={KINDS}
            onChange={(kind) => onChange(setKind(step, kind))}
          />
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            Ends after
          </Text>
          <ChoiceRow
            label="Ends after"
            value={step.end.type}
            options={ENDS}
            onChange={(type) => {
              if (type !== step.end.type) onChange({ ...step, end: defaultEnd(type) });
            }}
          />
          <EndStepper end={step.end} onChange={(end) => onChange({ ...step, end })} />
          {isRest ? null : (
            <>
              <View style={styles.targetRow}>
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                  Target
                </Text>
                <SelectMenu
                  value={step.target?.type ?? 'none'}
                  options={TARGETS}
                  accessibilityLabel="Target type"
                  onChange={(type) =>
                    onChange({ ...step, target: type === 'none' ? null : defaultTarget(type) })
                  }
                />
              </View>
              {step.target ? (
                <TargetStepper
                  target={step.target}
                  onChange={(target) => onChange({ ...step, target })}
                />
              ) : null}
            </>
          )}
          {actions}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, borderLeftWidth: 6, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', paddingLeft: space.xs, paddingRight: space.xs },
  toggle: { flex: 1 },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
  },
  summary: { flex: 1 },
  length: { fontWeight: '700' },
  editor: { gap: space.md, paddingHorizontal: space.md, paddingBottom: space.lg },
  targetRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  manual: { textAlign: 'center', paddingVertical: space.md },
});
