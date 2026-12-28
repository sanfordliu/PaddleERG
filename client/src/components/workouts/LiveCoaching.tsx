import { StyleSheet, View } from 'react-native';
import { Text, useTheme } from 'react-native-paper';
import {
  BASELINE_STEPS,
  coachedEffort,
  heartRateGuidance,
  isBaselineTest,
  type TrainingEffort,
} from '@paddleerg/shared';
import { useCoachingCache } from '@/src/account/coachingCache';
import { EFFORT_LABELS, useKnownMaxHr } from '@/src/components/coach/BaselinePanel';
import { formatPace } from '@/src/metrics/catalog';
import { useAthleteStore } from '@/src/store/athleteStore';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { space } from '@/src/theme';
import { runSteps } from '@/src/workouts/core/engine';

const INSTRUCTIONS: Record<TrainingEffort, string> = {
  easy: 'Paddle easily. You should be able to speak in full sentences.',
  steady: 'Paddle steadily. You should be able to speak in short sentences.',
  threshold: 'Hold a hard, controlled pace.',
  hard: 'Paddle hard and keep your technique smooth.',
};

/** Instructions and targets for the current step of a planned workout. */
export function LiveCoaching() {
  const theme = useTheme();
  const run = useWorkoutStore((s) => s.intervalRun);
  const leadIn = useWorkoutStore((s) => s.leadIn);
  const phase = useWorkoutStore((s) => s.phase);
  const heartRate = useWorkoutStore((s) => s.metrics.heartRateBpm);
  const manual = useAthleteStore((s) => s.bands);
  const workout = leadIn?.workout ?? run?.workout ?? null;
  const coaching = workout?.coaching;
  const baseline = useCoachingCache((s) =>
    coaching ? (s.baseline?.baselines[coaching.sport] ?? null) : null
  );
  const maxHr = useKnownMaxHr(baseline?.peakHeartRateBpm);
  if (!workout || !coaching || phase === 'finished') return null;
  const step = leadIn
    ? { ...workout.blocks[0].steps[0], blockIndex: 0, stepIndex: 0 }
    : run
      ? runSteps(run)[run.index]
      : null;
  if (!step || (!leadIn && run?.done)) return null;

  let instruction: string;
  const details: string[] = [];
  if (isBaselineTest(workout)) {
    instruction = BASELINE_STEPS[coaching.test!]?.[step.stepIndex]?.instruction ?? '';
  } else {
    const effort = coachedEffort(workout, step.blockIndex, step.stepIndex);
    if (step.kind === 'rest' || effort === 'rest') {
      instruction = 'Rest and let your breathing settle.';
    } else if (effort) {
      const target = coaching.targets?.[effort];
      instruction = `${EFFORT_LABELS[effort]}. ${INSTRUCTIONS[effort]}`;
      if (
        manual.pace?.userModified &&
        manual.pace.enabled &&
        manual.pace.lo != null &&
        manual.pace.hi != null
      ) {
        details.push(`${formatPace(manual.pace.lo)}–${formatPace(manual.pace.hi)} /500m`);
      } else if (target) {
        details.push(`${formatPace(target.pace.lo)}–${formatPace(target.pace.hi)} /500m`);
      }
      if (
        manual.power?.userModified &&
        manual.power.enabled &&
        manual.power.lo != null &&
        manual.power.hi != null
      ) {
        details.push(`${Math.round(manual.power.lo)}–${Math.round(manual.power.hi)} W`);
      } else if (target?.power) {
        details.push(`${target.power.lo}–${target.power.hi} W`);
      }
      if (
        manual.spm?.userModified &&
        manual.spm.enabled &&
        manual.spm.lo != null &&
        manual.spm.hi != null
      ) {
        details.push(`${Math.round(manual.spm.lo)}–${Math.round(manual.spm.hi)} SPM`);
      } else if (target?.spm) {
        details.push(`${target.spm.lo}–${target.spm.hi} SPM`);
      }
      const seconds = step.end.type === 'time' ? step.end.seconds : null;
      const hr = heartRateGuidance(effort, maxHr, seconds);
      const observedDiffers =
        effort === 'easy' &&
        maxHr != null &&
        baseline?.easyHeartRateBpm != null &&
        baseline.easyHeartRateBpm >= maxHr * 0.7;
      if (hr && !observedDiffers && heartRate != null && heartRate > 0) {
        details.push(`HR ${hr}`);
      }
    } else {
      return null;
    }
  }

  return (
    <View style={styles.wrap} accessibilityLiveRegion="polite">
      <Text variant="titleMedium" style={{ color: theme.colors.onBackground, fontWeight: '600' }}>
        {instruction}
      </Text>
      {details.length ? (
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          {details.join(' · ')}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.xs },
});
