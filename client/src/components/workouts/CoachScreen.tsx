import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Icon, TouchableRipple } from 'react-native-paper';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { paperTheme, space } from '@/src/theme';
import {
  runSteps,
  stepProgress,
  type IntervalRun,
  type StepProgress,
} from '@/src/workouts/core/engine';
import {
  expandWorkout,
  type PlannedStep,
  type StepTarget,
  type StructuredWorkout,
} from '@/src/workouts/core/format';
import { endLabel, formatClock, formatMeters, targetLabel } from '@/src/workouts/core/labels';

const { colors } = paperTheme;

/** True while a coached workout should show its step banner above the tiles. */
export function useCoachVisible(): boolean {
  return useWorkoutStore(
    (s) =>
      s.leadIn != null ||
      ((s.phase === 'active' || s.phase === 'paused') &&
        s.intervalRun != null &&
        !s.intervalRun.done)
  );
}

export function CoachScreen() {
  const leadIn = useWorkoutStore((s) => s.leadIn);
  const run = useWorkoutStore((s) => s.intervalRun);
  if (leadIn) {
    return <LeadInBanner workout={leadIn.workout} secondsLeft={leadIn.secondsLeft} />;
  }
  return run && !run.done ? <StepBanner run={run} /> : null;
}

/** "Paddle 2 of 4", counting only paddle steps, or "Rest". */
function stepTitle(steps: PlannedStep[], index: number): string {
  if (steps[index].kind === 'rest') return 'Rest';
  const paddles = steps.filter((s) => s.kind === 'paddle').length;
  const position = steps.slice(0, index + 1).filter((s) => s.kind === 'paddle').length;
  return paddles === 1 ? 'Paddle' : `Paddle ${position} of ${paddles}`;
}

function targetPhrase(target: StepTarget): string {
  return `at ${targetLabel(target)}${target.type === 'pace' ? ' pace' : ''}`;
}

function nextLabel(steps: PlannedStep[], index: number): string {
  const next = steps[index];
  if (!next) return 'Finish';
  const length = next.end.type === 'manual' ? '' : endLabel(next.end);
  const name = next.kind === 'rest' ? `Rest ${length}` : `Paddle ${length}`;
  const target = next.target ? ` ${targetPhrase(next.target)}` : '';
  return `${name.trim()}${target}`;
}

function progressLine(progress: StepProgress): { value: string; detail: string } {
  const { step, seconds, meters, strokes } = progress;
  const { end } = step;
  const isRest = step.kind === 'rest';
  switch (end.type) {
    case 'time': {
      const done = Math.floor(seconds);
      const left = formatClock(Math.max(0, end.seconds - done));
      return isRest
        ? { value: left, detail: `left of ${formatClock(end.seconds)}` }
        : { value: formatClock(done), detail: `of ${formatClock(end.seconds)} · ${left} left` };
    }
    case 'distance': {
      const done = Math.floor(meters);
      const left = Math.max(0, end.meters - done);
      return isRest
        ? { value: String(left), detail: `m left of ${formatMeters(end.meters)}` }
        : {
            value: String(done),
            detail: `of ${formatMeters(end.meters)} · ${formatMeters(left)} left`,
          };
    }
    case 'strokes': {
      const done = Math.floor(strokes);
      const left = Math.max(0, end.count - done);
      return isRest
        ? { value: String(left), detail: `strokes left of ${end.count}` }
        : { value: String(done), detail: `of ${end.count} strokes · ${left} left` };
    }
    case 'manual':
      return {
        value: formatClock(Math.floor(seconds)),
        detail: isRest ? 'resting' : `${formatMeters(Math.floor(meters))} so far`,
      };
  }
}

function CoachButton({
  label,
  icon,
  color,
  onPress,
}: {
  label: string;
  icon: string;
  color: string;
  onPress: () => void;
}) {
  return (
    <TouchableRipple
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={[styles.button, { borderColor: color }]}>
      <View style={styles.buttonRow}>
        <Icon source={icon} size={20} color={color} />
        <Text style={[styles.buttonLabel, { color }]}>{label}</Text>
      </View>
    </TouchableRipple>
  );
}

function Banner({
  rest,
  title,
  value,
  detail,
  fraction,
  nextTitle,
  nextValue,
  action,
}: {
  rest: boolean;
  title: string;
  value: string;
  detail: string;
  fraction: number | null;
  nextTitle: string;
  nextValue: string;
  action?: { label: string; icon: string; onPress: () => void };
}) {
  const { width } = useWindowDimensions();
  const compact = width < 560;
  const background = rest ? colors.secondary : colors.surface;
  const text = rest ? colors.onSecondary : colors.onSurface;
  const muted = rest ? '#06294a' : colors.onSurfaceVariant;
  const track = rest ? '#1a5c9e' : '#1c3657';
  const fill = rest ? colors.onSecondary : colors.secondary;

  return (
    <View style={[styles.banner, { backgroundColor: background, padding: compact ? 12 : 16 }]}>
      <Text numberOfLines={2} style={[styles.title, { color: text, fontSize: compact ? 20 : 24 }]}>
        {title}
      </Text>
      <View style={styles.row}>
        <View style={styles.progress}>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={[styles.value, { color: text, fontSize: compact ? 40 : 52 }]}>
            {value}
          </Text>
          <Text numberOfLines={2} style={[styles.detail, { color: muted }]}>
            {detail}
          </Text>
        </View>
        {action ? (
          <CoachButton label={action.label} icon={action.icon} color={text} onPress={action.onPress} />
        ) : null}
      </View>
      {fraction != null ? (
        <View style={[styles.bar, { backgroundColor: track }]}>
          <View style={[styles.fill, { width: `${Math.min(100, fraction * 100)}%`, backgroundColor: fill }]} />
        </View>
      ) : null}
      <View style={styles.row}>
        <Text style={[styles.nextTitle, { color: muted }]}>{nextTitle}</Text>
        <Text numberOfLines={1} style={[styles.nextValue, { color: text }]}>
          {nextValue}
        </Text>
      </View>
    </View>
  );
}

function StepBanner({ run }: { run: IntervalRun }) {
  const paused = useWorkoutStore((s) => s.phase === 'paused');
  const countdown = useWorkoutStore((s) => s.countdown);
  const endCurrentStep = useWorkoutStore((s) => s.endCurrentStep);
  const steps = runSteps(run);
  const progress = stepProgress(run);
  if (!progress) return null;

  const { step } = progress;
  const isRest = step.kind === 'rest';
  const text = progressLine(progress);
  const soon =
    countdown == null ? null : !steps[run.index + 1] ? 'Finish' : steps[run.index + 1].kind === 'rest' ? 'Rest' : 'Paddle';
  const canSkip = paused || isRest || step.end.type === 'manual';
  const skipLabel = paused
    ? 'Skip this step'
    : isRest
      ? step.end.type === 'manual'
        ? 'End rest'
        : 'Skip rest'
      : 'Next step';

  return (
    <Banner
      rest={isRest}
      title={paused ? `${stepTitle(steps, run.index)}, paused` : stepTitle(steps, run.index)}
      value={text.value}
      detail={text.detail}
      fraction={progress.goal != null ? progress.fraction : null}
      nextTitle={soon ? `${soon} in ${countdown}` : 'Next'}
      nextValue={nextLabel(steps, run.index + 1)}
      action={
        canSkip
          ? {
              label: skipLabel,
              icon: 'skip-next',
              onPress: () => endCurrentStep(run.index),
            }
          : undefined
      }
    />
  );
}

function LeadInBanner({
  workout,
  secondsLeft,
}: {
  workout: StructuredWorkout;
  secondsLeft: number;
}) {
  const cancelLeadIn = useWorkoutStore((s) => s.cancelLeadIn);
  const steps = expandWorkout(workout);
  const first = steps[0];
  return (
    <Banner
      rest
      title="Get ready"
      value={String(secondsLeft)}
      detail={first ? stepTitle(steps, 0) : 'Starting'}
      fraction={null}
      nextTitle="First"
      nextValue={first ? nextLabel(steps, 0) : 'Paddle'}
      action={{ label: 'Cancel', icon: 'close', onPress: cancelLeadIn }}
    />
  );
}

const styles = StyleSheet.create({
  banner: {
    borderRadius: 16,
    gap: space.sm,
    flexShrink: 0,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
  },
  title: { fontWeight: '800' },
  progress: { flex: 1, minWidth: 0 },
  detail: { fontWeight: '700', marginTop: 2 },
  value: { fontWeight: '800', fontVariant: ['tabular-nums'] },
  bar: { height: 10, borderRadius: 999, overflow: 'hidden' },
  fill: { height: '100%' },
  nextTitle: { fontWeight: '700', fontSize: 16 },
  nextValue: { fontWeight: '700', fontSize: 18, flexShrink: 1, textAlign: 'right' },
  button: {
    borderWidth: 2,
    borderRadius: 999,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: space.md,
  },
  buttonRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  buttonLabel: { fontWeight: '700', fontSize: 16 },
});
