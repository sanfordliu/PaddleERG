import { useState, type ReactNode } from 'react';
import {
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type TextStyle,
} from 'react-native';
import { Icon, TouchableRipple } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { LiveMetrics } from '@/src/ble/types';
import { fitFontSize } from '@/src/components/fitText';
import { Notice } from '@/src/components/Notice';
import { formatPace } from '@/src/metrics/catalog';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { accents, paperTheme, space } from '@/src/theme';
import {
  runSteps,
  startRun,
  stepProgress,
  type IntervalRun,
  type StepProgress,
} from '@/src/workouts/core/engine';
import type { PlannedStep, StepTarget } from '@/src/workouts/core/format';
import { endLabel, formatClock, formatMeters, targetLabel } from '@/src/workouts/core/labels';
import { primeCues } from '@/src/workouts/cues';
import { liveTargetValue, targetStatus, type TargetStatus } from '@/src/workouts/targetStatus';

const { colors } = paperTheme;

interface Palette {
  background: string;
  text: string;
  muted: string;
  accent: string;
  onAccent: string;
  track: string;
  past: string;
  current: string;
}

const PADDLE: Palette = {
  background: colors.background,
  text: colors.onBackground,
  muted: colors.onSurfaceVariant,
  accent: colors.secondary,
  onAccent: colors.onSecondary,
  track: '#1c3657',
  past: '#2f6ba8',
  current: colors.onBackground,
};

/** Rest turns the whole screen bright so the change is clear from a distance. */
const REST: Palette = {
  background: colors.secondary,
  text: colors.onSecondary,
  muted: '#06294a',
  accent: colors.onSecondary,
  onAccent: colors.secondary,
  track: '#8cc3ff',
  past: '#1a5c9e',
  current: colors.onSecondary,
};

/** Above this many steps the bar shows overall progress, as segments would be too thin. */
const MAX_SEGMENTS = 30;

/** True while the coach replaces the home screen's tiles. */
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
    const preview = startRun(leadIn.workout, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 });
    return <LeadInView run={preview} secondsLeft={leadIn.secondsLeft} />;
  }
  return run && !run.done ? <StepView run={run} /> : null;
}

function useCoachLayout() {
  const { width, height } = useWindowDimensions();
  const wide = width > height;
  const scale = wide ? Math.min(width / 820, height / 540) : Math.min(width / 390, height / 800);
  const unit = Math.min(2.2, Math.max(0.6, scale));
  return { wide, size: (n: number) => Math.round(n * unit) };
}

/** One line of text as large as its box allows. */
function BigText({ children, color }: { children: string; color: string }) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setBox((b) =>
      Math.abs(b.width - width) > 1 || Math.abs(b.height - height) > 1 ? { width, height } : b
    );
  };
  // Every digit is the same width, so the size only changes with the number of characters.
  const fontSize = fitFontSize(children.replace(/\d/g, '0'), box.width, box.height * 1.15);
  return (
    <View style={styles.big} onLayout={onLayout}>
      <Text
        numberOfLines={1}
        allowFontScaling={false}
        style={[styles.number, { color, fontSize, lineHeight: Math.round(fontSize * 1.02) }]}>
        {children}
      </Text>
    </View>
  );
}

function Line({
  children,
  size,
  color,
  style,
}: {
  children: ReactNode;
  size: number;
  color: string;
  style?: StyleProp<TextStyle>;
}) {
  return (
    <Text
      numberOfLines={1}
      adjustsFontSizeToFit
      allowFontScaling={false}
      style={[styles.line, { fontSize: size, lineHeight: Math.round(size * 1.25), color }, style]}>
      {children}
    </Text>
  );
}

function CoachButton({
  label,
  icon,
  color,
  background,
  size,
  onPress,
}: {
  label: string;
  icon: string;
  color: string;
  /** Outlined when left out. */
  background?: string;
  size: number;
  onPress: () => void;
}) {
  return (
    <TouchableRipple
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={[
        styles.button,
        { minHeight: Math.max(48, size * 2.4), borderColor: background ?? color },
        background ? { backgroundColor: background } : null,
      ]}>
      <View style={styles.buttonRow}>
        <Icon source={icon} size={size * 1.2} color={color} />
        <Line size={size} color={color}>
          {label}
        </Line>
      </View>
    </TouchableRipple>
  );
}

function stepWeight({ kind, end, target }: PlannedStep): number {
  const pace = target?.type === 'pace' ? target.secondsPer500m : 150;
  if (end.type === 'time') return end.seconds;
  if (end.type === 'distance') return (end.meters / 500) * pace;
  if (end.type === 'strokes') return end.count * 1.2;
  return kind === 'rest' ? 60 : 120;
}

function StepBar({ run, palette }: { run: IntervalRun; palette: Palette }) {
  const steps = runSteps(run);
  if (steps.length > MAX_SEGMENTS) {
    return (
      <View style={[styles.segment, { backgroundColor: palette.track }]}>
        <View
          style={[
            styles.fill,
            { width: `${(run.index / steps.length) * 100}%`, backgroundColor: palette.current },
          ]}
        />
      </View>
    );
  }
  const longest = Math.max(...steps.map(stepWeight));
  return (
    <View style={styles.segments}>
      {steps.map((step, i) => (
        <View
          key={i}
          style={[
            styles.segment,
            {
              flex: Math.max(stepWeight(step), longest / 4),
              backgroundColor:
                i < run.index ? palette.past : i === run.index ? palette.current : palette.track,
            },
          ]}
        />
      ))}
    </View>
  );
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

/** Large number for the step and the lines under it. */
function progressText(progress: StepProgress): { value: string; goal: string; left: string } {
  const { step, seconds, meters, strokes } = progress;
  const { end } = step;
  const isRest = step.kind === 'rest';
  switch (end.type) {
    case 'time': {
      const done = Math.floor(seconds);
      const left = formatClock(Math.max(0, end.seconds - done));
      return isRest
        ? { value: left, goal: `left of ${formatClock(end.seconds)}`, left: '' }
        : { value: formatClock(done), goal: `of ${formatClock(end.seconds)}`, left: `${left} left` };
    }
    case 'distance': {
      const done = Math.floor(meters);
      const left = Math.max(0, end.meters - done);
      return isRest
        ? { value: String(left), goal: `left of ${formatMeters(end.meters)}`, left: '' }
        : {
            value: String(done),
            goal: `of ${formatMeters(end.meters)}`,
            left: `${formatMeters(left)} left`,
          };
    }
    case 'strokes': {
      const done = Math.floor(strokes);
      const left = Math.max(0, end.count - done);
      return isRest
        ? { value: String(left), goal: `left of ${end.count} strokes`, left: '' }
        : { value: String(done), goal: `of ${end.count} strokes`, left: `${left} left` };
    }
    case 'manual':
      return {
        value: formatClock(Math.floor(seconds)),
        goal: isRest ? 'resting' : 'so far',
        left: isRest ? '' : formatMeters(Math.floor(meters)),
      };
  }
}

const STATUS_BACKGROUND = {
  in: [accents.targetIn, accents.targetIn],
  under: [accents.targetUnderNear, accents.targetUnderFar],
  over: [accents.targetOverNear, accents.targetOverFar],
} as const;

function readout(
  target: StepTarget | null,
  metrics: LiveMetrics,
  averagePace: number | null
): { label: string; value: string; status: TargetStatus | null } {
  if (target && target.type !== 'pace') {
    const live = liveTargetValue(target, metrics);
    return {
      label: target.type === 'power' ? 'Watts now' : 'SPM now',
      value: live == null ? '—' : String(Math.round(live)),
      status: live == null ? null : targetStatus(target, live),
    };
  }
  // Ergs that never send a live pace still get one worked out from the step so far.
  const reportsPace = metrics.instantaneousPaceSecondsPer500m != null;
  const pace = reportsPace
    ? liveTargetValue({ type: 'pace', secondsPer500m: 0 }, metrics)
    : (averagePace ?? undefined);
  return {
    label: reportsPace ? 'Pace now' : 'Average pace',
    value: formatPace(pace),
    status: target && pace != null ? targetStatus(target, pace) : null,
  };
}

function EffortPanel({
  progress,
  size,
  wide,
}: {
  progress: StepProgress;
  size: (n: number) => number;
  wide: boolean;
}) {
  const metrics = useWorkoutStore((s) => s.metrics);
  const { target } = progress.step;
  const { label, value, status } = readout(target, metrics, progress.averagePaceSecondsPer500m);
  const { strokeRateSpm, heartRateBpm } = metrics;

  const extras: string[] = [];
  if (strokeRateSpm != null && target?.type !== 'strokeRate' && (wide || !target)) {
    extras.push(`${Math.round(strokeRateSpm)} SPM`);
  }
  if (heartRateBpm != null && (wide || target)) extras.push(`${heartRateBpm} bpm`);

  return (
    <View
      style={[
        styles.panel,
        {
          padding: size(14),
          backgroundColor: status
            ? STATUS_BACKGROUND[status.side][status.far ? 1 : 0]
            : colors.surface,
        },
      ]}>
      <View style={styles.between}>
        <Line size={size(24)} color={colors.onSecondaryContainer}>
          {label}
        </Line>
        {status ? (
          <Line size={size(24)} color={colors.onSurface}>
            {status.text}
          </Line>
        ) : null}
      </View>
      <View style={styles.readout}>
        <BigText color={colors.onSurface}>{value}</BigText>
        {status && status.side !== 'in' ? (
          <Icon
            source={status.side === 'over' ? 'arrow-up-bold' : 'arrow-down-bold'}
            size={size(52)}
            color={colors.onSurface}
          />
        ) : null}
      </View>
      <View style={styles.between}>
        <Line size={size(26)} color={target ? colors.onSurface : colors.onSurfaceVariant}>
          {target ? `Target ${targetLabel(target)}` : 'No target'}
        </Line>
        {extras.length > 0 ? (
          <Line size={size(22)} color={colors.onSurface}>
            {extras.join(', ')}
          </Line>
        ) : null}
      </View>
    </View>
  );
}

function NextCard({
  steps,
  index,
  size,
}: {
  steps: PlannedStep[];
  index: number;
  size: (n: number) => number;
}) {
  const next = steps[index];
  return (
    <View style={[styles.card, { padding: size(16), backgroundColor: colors.onSecondary }]}>
      <Line size={size(22)} color={colors.onSurfaceVariant}>
        {next ? `Next: ${stepTitle(steps, index)}` : 'Next'}
      </Line>
      <Line size={size(40)} color={colors.onBackground}>
        {next ? endLabel(next.end) : 'Finish'}
      </Line>
      {next?.target ? (
        <Line size={size(30)} color={colors.onBackground}>
          {targetPhrase(next.target)}
        </Line>
      ) : null}
    </View>
  );
}

function LastPaddle({ run, size }: { run: IntervalRun; size: (n: number) => number }) {
  const last = run.results.filter((r) => r.kind === 'paddle').at(-1);
  if (last?.averagePaceSecondsPer500m == null) return null;
  return (
    <View style={styles.between}>
      <Line size={size(24)} color={REST.text}>
        {`Last ${formatMeters(last.meters)}`}
      </Line>
      <Line size={size(24)} color={REST.text}>
        {`${formatPace(last.averagePaceSecondsPer500m)} avg`}
      </Line>
    </View>
  );
}

function Frame({
  palette,
  title,
  action,
  children,
  size,
}: {
  palette: Palette;
  title: string;
  action?: ReactNode;
  children: ReactNode;
  size: (n: number) => number;
}) {
  const error = useWorkoutStore((s) => s.error);
  const clearError = useWorkoutStore((s) => s.clearError);
  return (
    <SafeAreaView
      style={[styles.screen, { backgroundColor: palette.background }]}
      edges={['top', 'left', 'right', 'bottom']}>
      <View style={[styles.body, { padding: size(16), gap: size(12) }]}>
        <View style={[styles.between, { minHeight: size(56) }]}>
          <Line size={size(30)} color={palette.text}>
            {title}
          </Line>
          {action}
        </View>
        {error ? <Notice tone="error" message={error} onDismiss={clearError} /> : null}
        {children}
      </View>
    </SafeAreaView>
  );
}

function StepView({ run }: { run: IntervalRun }) {
  const { wide, size } = useCoachLayout();
  const paused = useWorkoutStore((s) => s.phase === 'paused');
  const countdown = useWorkoutStore((s) => s.countdown);
  const pauseWorkout = useWorkoutStore((s) => s.pauseWorkout);
  const endCurrentStep = useWorkoutStore((s) => s.endCurrentStep);

  const steps = runSteps(run);
  const progress = stepProgress(run);
  if (!progress) return null;
  const { step } = progress;
  const isRest = step.kind === 'rest';
  const palette = isRest ? REST : PADDLE;
  const text = progressText(progress);
  const next = steps[run.index + 1];
  const nextLabel = !next
    ? 'Finish'
    : next.kind === 'rest'
      ? `Rest ${next.end.type === 'manual' ? '' : endLabel(next.end)}`.trim()
      : `Paddle ${next.end.type === 'manual' ? '' : endLabel(next.end)}`.trim();
  const soon = countdown == null ? null : !next ? 'Finish' : next.kind === 'rest' ? 'Rest' : 'Paddle';

  const main = (
    <View style={[styles.column, { gap: size(8) }]}>
      <BigText color={palette.text}>{text.value}</BigText>
      <View style={styles.between}>
        <Line size={size(30)} color={palette.text}>
          {text.goal}
        </Line>
        {text.left ? (
          <Line size={size(30)} color={palette.muted}>
            {text.left}
          </Line>
        ) : null}
      </View>
      {progress.goal != null ? (
        <View style={[styles.bar, { height: size(22), backgroundColor: palette.track }]}>
          <View
            style={[
              styles.fill,
              { width: `${progress.fraction * 100}%`, backgroundColor: palette.accent },
            ]}
          />
        </View>
      ) : null}
    </View>
  );

  const endButton =
    step.end.type === 'manual' || isRest ? (
      <CoachButton
        label={isRest ? (step.end.type === 'manual' ? 'End rest' : 'Skip rest') : 'Next step'}
        icon="skip-next"
        color={isRest ? palette.text : palette.onAccent}
        background={isRest ? undefined : palette.accent}
        size={size(24)}
        onPress={() => endCurrentStep(run.index)}
      />
    ) : null;

  const side = (
    <View style={[styles.column, { gap: size(12) }]}>
      {paused ? (
        <PausedPanel run={run} palette={palette} size={size} />
      ) : isRest ? (
        <>
          <NextCard steps={steps} index={run.index + 1} size={size} />
          <LastPaddle run={run} size={size} />
          <View style={styles.spacer} />
          {endButton}
        </>
      ) : (
        <>
          <EffortPanel progress={progress} size={size} wide={wide} />
          {endButton}
        </>
      )}
    </View>
  );

  return (
    <Frame
      palette={palette}
      title={paused ? `${stepTitle(steps, run.index)}, paused` : stepTitle(steps, run.index)}
      size={size}
      action={
        paused ? null : (
          <TouchableRipple
            borderless
            accessibilityRole="button"
            accessibilityLabel="Pause workout"
            onPress={pauseWorkout}
            style={[
              styles.pause,
              { width: size(56), height: size(56), backgroundColor: palette.accent },
            ]}>
            <Icon source="pause" size={size(34)} color={palette.onAccent} />
          </TouchableRipple>
        )
      }>
      <StepBar run={run} palette={palette} />
      <View style={[styles.columns, { flexDirection: wide ? 'row' : 'column', gap: size(14) }]}>
        {main}
        {side}
      </View>
      {isRest && !soon ? null : (
        <View
          style={[
            styles.between,
            styles.next,
            soon ? { backgroundColor: palette.text, paddingHorizontal: size(12) } : null,
          ]}>
          <Line size={size(soon ? 32 : 24)} color={soon ? palette.background : palette.muted}>
            {soon ?? 'Next'}
          </Line>
          <Line size={size(32)} color={soon ? palette.background : palette.text}>
            {soon ? `in ${countdown}` : nextLabel}
          </Line>
        </View>
      )}
    </Frame>
  );
}

function PausedPanel({
  run,
  palette,
  size,
}: {
  run: IntervalRun;
  palette: Palette;
  size: (n: number) => number;
}) {
  const connection = useWorkoutStore((s) => s.connection);
  const chooseFtmsDevice = useWorkoutStore((s) => s.chooseFtmsDevice);
  const resumeWorkout = useWorkoutStore((s) => s.resumeWorkout);
  const finishWorkout = useWorkoutStore((s) => s.finishWorkout);
  const endCurrentStep = useWorkoutStore((s) => s.endCurrentStep);
  return (
    <>
      {connection === 'connected' ? (
        <CoachButton
          label="Resume"
          icon="play"
          color={colors.onTertiary}
          background={colors.tertiary}
          size={size(30)}
          onPress={() => {
            primeCues();
            resumeWorkout();
          }}
        />
      ) : (
        <>
          <Line size={size(20)} color={palette.text}>
            {connection === 'reconnecting'
              ? 'ERG disconnected. Reconnecting…'
              : connection === 'connecting'
                ? 'Connecting to your ERG…'
                : 'Connect your ERG to resume.'}
          </Line>
          <CoachButton
            label="Connect ERG"
            icon="bluetooth"
            color={colors.onPrimary}
            background={colors.primary}
            size={size(26)}
            onPress={() => void chooseFtmsDevice()}
          />
        </>
      )}
      <CoachButton
        label="Skip this step"
        icon="skip-next"
        color={palette.text}
        size={size(24)}
        onPress={() => endCurrentStep(run.index)}
      />
      <CoachButton
        label="Finish workout"
        icon="flag-checkered"
        color={palette.text}
        size={size(24)}
        onPress={finishWorkout}
      />
    </>
  );
}

function LeadInView({ run, secondsLeft }: { run: IntervalRun; secondsLeft: number }) {
  const { wide, size } = useCoachLayout();
  const cancelLeadIn = useWorkoutStore((s) => s.cancelLeadIn);
  return (
    <Frame palette={REST} title="Get ready" size={size}>
      <StepBar run={{ ...run, index: -1 }} palette={REST} />
      <View style={[styles.columns, { flexDirection: wide ? 'row' : 'column', gap: size(14) }]}>
        <View style={styles.column}>
          <BigText color={REST.text}>{String(secondsLeft)}</BigText>
        </View>
        <View style={[styles.column, { gap: size(12) }]}>
          <NextCard steps={runSteps(run)} index={0} size={size} />
          <View style={styles.spacer} />
          <CoachButton
            label="Cancel"
            icon="close"
            color={REST.text}
            size={size(24)}
            onPress={cancelLeadIn}
          />
        </View>
      </View>
    </Frame>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  body: { flex: 1, minHeight: 0 },
  columns: { flex: 1, minHeight: 0 },
  column: { flex: 1, minHeight: 0, minWidth: 0 },
  between: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
  },
  big: { flex: 1, alignSelf: 'stretch', minHeight: 0, minWidth: 0, justifyContent: 'center', overflow: 'hidden' },
  number: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  line: { fontWeight: '700', flexShrink: 1, fontVariant: ['tabular-nums'] },
  segments: { flexDirection: 'row', gap: 4 },
  segment: { height: 10, borderRadius: 5, overflow: 'hidden' },
  bar: { borderRadius: 999, overflow: 'hidden' },
  fill: { height: '100%' },
  panel: { flex: 1, minHeight: 0, borderRadius: 16 },
  readout: { flex: 1, minHeight: 0, flexDirection: 'row', alignItems: 'center' },
  card: { borderRadius: 16 },
  spacer: { flex: 1 },
  next: { borderRadius: 12 },
  pause: { borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  button: { borderWidth: 2, borderRadius: 999, justifyContent: 'center', overflow: 'hidden' },
  buttonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
  },
});
