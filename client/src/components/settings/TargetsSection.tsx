import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { Button, Text, useTheme } from 'react-native-paper';
import { useCoachingCache } from '@/src/account/coachingCache';
import { refreshCoachingTargets, useCoachingTargets } from '@/src/account/coachingTargets';
import { Notice } from '@/src/components/Notice';
import { BaselineSummary } from '@/src/components/coach/BaselinePanel';
import { SettingsSection } from '@/src/components/settings/SettingsSection';
import { TargetRow } from '@/src/components/settings/TargetRow';
import { oneLineGoal } from '@/src/account/plan';
import { TARGET_METRIC_IDS, type TargetMetricId } from '@/src/metrics/bands';
import { useAthleteStore } from '@/src/store/athleteStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { space } from '@/src/theme';

export function TargetsSection({ onCreatePlan }: { onCreatePlan?: () => void }) {
  const theme = useTheme();
  const focused = useIsFocused();
  const sportType = useStravaStore((s) => s.sportType);
  const applyDefaults = useAthleteStore((s) => s.applyDefaults);
  const bands = useAthleteStore((s) => s.bands);
  const derived = useCoachingTargets();
  const error = useCoachingCache((s) => s.error);
  const [expanded, setExpanded] = useState<TargetMetricId | null>(null);
  const toggle = (id: TargetMetricId) => setExpanded((cur) => (cur === id ? null : id));
  const muted = { color: theme.colors.onSurfaceVariant };
  const hasCustom = TARGET_METRIC_IDS.some((id) => bands[id]?.userModified);

  useEffect(() => {
    if (focused) void refreshCoachingTargets();
  }, [focused]);

  return (
    <View>
      <SettingsSection
        title="Targets"
        hint="Green is on target. Blue means under, orange or red means over. Arrows show whether to push or ease off.">
        <View style={styles.source}>
          {error ? (
            <Notice
              tone="warning"
              message="Could not load your goal and training plan."
              actions={[{ label: 'Try again', onPress: () => void refreshCoachingTargets() }]}
            />
          ) : null}
          {derived ? (
            <>
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
                Goal: {oneLineGoal(derived.goal)}
              </Text>
              {derived.session ? (
                <Text variant="bodyMedium" style={muted}>
                  Training plan, session {derived.session.number} of {derived.session.count}:{' '}
                  {derived.session.name}
                </Text>
              ) : (
                <Text variant="bodyMedium" style={muted}>
                  {derived.planGoalChanged
                    ? 'Your goal changed since you accepted your training plan. These targets follow your new goal until you accept a plan for it.'
                    : 'These targets follow your goal. Accept a training plan to set them from each planned workout.'}
                </Text>
              )}
            </>
          ) : (
            <Text variant="bodyMedium" style={muted}>
              Save a goal or accept a training plan to set your targets. These targets use your profile
              and training history.
            </Text>
          )}
          {onCreatePlan && derived?.source !== 'plan' ? (
            <Button
              mode="text"
              icon="flag-outline"
              onPress={onCreatePlan}
              style={styles.reset}>
              {derived?.planGoalChanged ? 'Plan for my new goal' : 'Plan with AI'}
            </Button>
          ) : null}
        </View>
        <BaselineSummary />
        {TARGET_METRIC_IDS.map((id) => (
          <TargetRow
            key={id}
            id={id}
            expanded={expanded === id}
            onToggleExpanded={() => toggle(id)}
          />
        ))}
      </SettingsSection>

      <View style={styles.footer}>
        {!derived || hasCustom ? (
          <Button
            mode="outlined"
            textColor={theme.colors.onSurface}
            onPress={() => applyDefaults(sportType, true)}
            style={styles.reset}>
            Clear all my custom zones and targets
          </Button>
        ) : null}
        <Text variant="bodySmall" style={muted}>
          {derived
            ? 'Coaching heuristics, not medical advice. Targets update when your goal, training plan or fitness changes.'
            : 'Coaching heuristics, not medical advice. Zones and targets follow your profile and workouts until you edit them.'}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  source: {
    marginHorizontal: space.md,
    marginBottom: space.md,
    gap: space.sm,
  },
  footer: {
    marginHorizontal: space.md,
    marginBottom: space.xl,
    gap: space.md,
  },
  reset: {
    alignSelf: 'flex-start',
  },
});
