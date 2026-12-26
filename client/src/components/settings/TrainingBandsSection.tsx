import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import { Notice } from '@/src/components/Notice';
import { TestWorkoutModal } from '@/src/components/TestWorkoutModal';
import { SettingsSection } from '@/src/components/settings/SettingsSection';
import { formatPace } from '@/src/metrics/catalog';
import { EFFORT_WINDOW_DAYS, paceBands, recentCounts } from '@/src/metrics/trainingBands';
import { describeChange } from '@/src/metrics/trainingNotes';
import { useAthleteStore } from '@/src/store/athleteStore';
import { STRAVA_SPORT_OPTIONS, useStravaStore } from '@/src/store/stravaStore';
import { trainingContext, useTrainingStore } from '@/src/store/trainingStore';
import { space } from '@/src/theme';

/** Pace bands for the selected sport, what they are based on, and recent changes. */
export function TrainingBandsSection() {
  const theme = useTheme();
  const training = useTrainingStore();
  const sportType = useStravaStore((s) => s.sportType);
  const birthYear = useAthleteStore((s) => s.profile.birthYear);
  const manualMaxHr = useAthleteStore((s) => s.hrZones.maxHr != null);
  const ownPace = useAthleteStore((s) => !!s.bands.pace?.userModified);
  const [testOpen, setTestOpen] = useState(false);
  const [now] = useState(() => Date.now());

  const sport = STRAVA_SPORT_OPTIONS.find((o) => o.value === sportType)?.label ?? sportType;
  const band = training.bands[sportType];
  const { hard } = recentCounts(training, sportType, trainingContext(), now);
  const muted = { color: theme.colors.onSurfaceVariant };

  const status = !band
    ? 'Starting estimate. Pace bands need one even, hard effort of 10 minutes or more.'
    : !hard
      ? `Out of date. No hard effort in the last ${EFFORT_WINDOW_DAYS} days.`
      : band.confident
        ? 'Based on your best short and long efforts.'
        : 'A cautious estimate from one kind of effort. A hard 3 to 8 minutes and a hard 15 to 30 minutes would improve it.';

  const kinds = manualMaxHr ? ([sportType] as const) : ([sportType, 'maxHr'] as const);

  return (
    <SettingsSection
      title={`${sport} pace bands`}
      hint="Worked out from your saved workouts. Small changes apply on their own, and larger ones ask first. Values you set yourself are never replaced.">
      <View style={styles.content}>
        {band ? (
          <View>
            {paceBands(band.value).map(({ name, fast, slow }) => (
              <View key={name} style={styles.row}>
                <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
                  {name}
                </Text>
                <Text variant="bodyMedium" style={[styles.range, muted]}>
                  {`${formatPace(fast)}–${formatPace(slow)} /500m`}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        <Text variant="bodyMedium" style={muted}>
          {status}
        </Text>
        {kinds.map((kind) => {
          const asking = training.asking[kind];
          const applied = training.applied[kind];
          if (asking) {
            return (
              <Notice
                key={kind}
                message={describeChange(asking, 'asking', ownPace)}
                actions={[
                  { label: 'Change', onPress: () => training.accept(kind) },
                  { label: 'Keep current', onPress: () => training.decline(kind) },
                ]}
              />
            );
          }
          return applied ? (
            <Notice
              key={kind}
              message={describeChange(applied, 'applied', ownPace)}
              actions={[{ label: 'Undo', onPress: () => training.undo(kind) }]}
            />
          ) : null;
        })}
        {birthYear == null && !manualMaxHr ? (
          <Text variant="bodyMedium" style={muted}>
            Add your birth year or max heart rate so heart rate can show which efforts were hard.
          </Text>
        ) : null}
        {!hard ? (
          <Button mode="contained-tonal" onPress={() => setTestOpen(true)} style={styles.test}>
            See the 20-minute test
          </Button>
        ) : null}
      </View>
      <TestWorkoutModal visible={testOpen} onClose={() => setTestOpen(false)} />
    </SettingsSection>
  );
}

const styles = StyleSheet.create({
  content: { marginHorizontal: space.md, gap: space.md },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 32,
  },
  range: { fontVariant: ['tabular-nums'] },
  test: { alignSelf: 'flex-start' },
});
