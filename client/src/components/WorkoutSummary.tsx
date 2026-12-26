import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Button, Switch, Text, useTheme } from 'react-native-paper';
import { Notice } from '@/src/components/Notice';
import { AccountSaveNotice } from '@/src/components/SaveStatusNotice';
import { StravaConnectButton } from '@/src/components/StravaConnectButton';
import { formatDuration, formatPace } from '@/src/metrics/catalog';
import {
  friendlyShareStatus,
  shareStatusTone,
  shouldOfferShareRetry,
} from '@/src/store/saveShare';
import { useSharePreferenceStore } from '@/src/store/sharePreferenceStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { EFFORT_OPTIONS, effortLabel } from '@/src/store/workoutRecord';
import { space } from '@/src/theme';
import { useDeviceStorageStore } from '@/src/store/workoutStore';
import type { LiveMetrics, WorkoutSample } from '@/src/ble/types';

interface Props {
  workout: {
    /** Only once saved. */
    id?: string;
    startedAt: number;
    endedAt: number;
    metrics: LiveMetrics;
    samples: WorkoutSample[];
    effortRating?: number | null;
  };
  /** Real start time. `workout.startedAt` moves when an unsaved workout is resumed. */
  startedAt: number;
  /** The session was saved, though its account may not have it yet. See `savedTo`. */
  saved: boolean;
  savedTo: 'device' | 'sending' | 'account' | null;
  /** Save was tapped and is still working out where to save. */
  saving: boolean;
  canResume: boolean;
  onSave: (effortRating: number | null) => void;
  onRetryShare: () => void;
  onDiscard: () => void;
  onResume: () => void;
  onDone: () => void;
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  const theme = useTheme();
  return (
    <View style={styles.summaryRow}>
      <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
        {label}
      </Text>
      <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
        {value}
      </Text>
    </View>
  );
}

/** One optional tap. Tapping the chosen value again clears it. */
function EffortPicker({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const theme = useTheme();
  return (
    <View style={styles.effort}>
      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
        How hard was it? (optional)
      </Text>
      <View style={styles.effortRow} accessibilityRole="radiogroup">
        {EFFORT_OPTIONS.map((o) => {
          const selected = o.value === value;
          return (
            <Pressable
              key={o.value}
              onPress={() => onChange(selected ? null : o.value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              accessibilityLabel={`Effort: ${o.label}`}
              style={[
                styles.effortOption,
                {
                  backgroundColor: selected ? theme.colors.secondary : theme.colors.surfaceVariant,
                  borderRadius: theme.roundness,
                },
              ]}>
              <Text
                variant="labelMedium"
                numberOfLines={1}
                style={{ color: selected ? theme.colors.onSecondary : theme.colors.onSurface }}>
                {o.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Finished-workout summary. On small screens it replaces the metric tiles. */
export function WorkoutSummary({
  workout,
  startedAt,
  saved,
  savedTo,
  saving,
  canResume,
  onSave,
  onRetryShare,
  onDiscard,
  onResume,
  onDone,
}: Props) {
  const theme = useTheme();
  const [effort, setEffort] = useState<number | null>(null);
  const savedEffort = saved ? effortLabel(workout.effortRating) : null;
  const shareOnSave = useSharePreferenceStore((s) => s.shareOnSave);
  const setShareOnSave = useSharePreferenceStore((s) => s.setShareOnSave);
  const stravaConnected = useStravaStore((s) => s.serverConnected || Boolean(s.tokens));
  const shareStatus = useStravaStore((s) => s.status);
  const clearShareStatus = useStravaStore((s) => s.clearStatus);
  const deviceFailed = useDeviceStorageStore((s) => s.failing) && savedTo === 'device';
  const canRetryShare = shouldOfferShareRetry(saved, shareOnSave, stravaConnected, shareStatus);
  const elapsed =
    workout.metrics.elapsedSeconds ??
    Math.max(1, Math.round((workout.endedAt - workout.startedAt) / 1000));
  const distance =
    workout.metrics.distanceMeters != null
      ? `${Math.round(workout.metrics.distanceMeters)} m`
      : '—';
  const pace = formatPace(workout.metrics.averagePaceSecondsPer500m);
  const when = new Date(startedAt).toLocaleString();

  return (
    <View
      style={[
        styles.wrap,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.outlineVariant,
          borderRadius: theme.roundness,
        },
      ]}>
      <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
        Workout summary
      </Text>
      <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
        {saved
          ? savedTo === 'device' && !deviceFailed
            ? 'Saved on this device. Close to start another workout.'
            : 'Close to start another workout.'
          : 'Save, discard, or resume this workout. Turn on Share to upload to Strava when you save.'}
      </Text>

      <View
        style={[
          styles.summary,
          {
            backgroundColor: theme.colors.surfaceVariant,
            borderRadius: theme.roundness,
          },
        ]}>
        <SummaryRow label="Started" value={when} />
        <SummaryRow label="Duration" value={formatDuration(elapsed)} />
        <SummaryRow label="Distance" value={distance} />
        <SummaryRow label="Avg pace" value={pace === '—' ? '—' : `${pace} /500m`} />
        {savedEffort ? <SummaryRow label="Effort" value={savedEffort} /> : null}
      </View>

      {deviceFailed ? (
        <Notice
          tone="error"
          message="Not saved. This device is out of storage, so this workout is lost if you reload or close this page."
        />
      ) : null}
      {saved && workout.id && (savedTo === 'sending' || savedTo === 'account') ? (
        <AccountSaveNotice id={workout.id} confirmed={savedTo === 'account'} />
      ) : null}

      {!saved ? <EffortPicker value={effort} onChange={setEffort} /> : null}

      {!saved ? (
        <View
          style={[
            styles.shareToggle,
            {
              backgroundColor: theme.colors.surfaceVariant,
              borderRadius: theme.roundness,
            },
          ]}>
          <View style={styles.shareCopy}>
            <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
              Share
            </Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
              Upload to Strava on Save
            </Text>
          </View>
          <Switch
            value={shareOnSave}
            onValueChange={setShareOnSave}
            accessibilityLabel={`Share after save ${shareOnSave ? 'on' : 'off'}`}
          />
        </View>
      ) : null}

      {saved && shareOnSave && shareStatus ? (
        <Notice
          tone={shareStatusTone(shareStatus)}
          message={friendlyShareStatus(shareStatus)}
          onDismiss={shareStatus === 'Uploading to Strava…' ? undefined : clearShareStatus}
        />
      ) : null}

      {saved && shareOnSave && !stravaConnected ? <StravaConnectButton showNotice={false} /> : null}

      {canRetryShare ? (
        <Button
          mode="contained"
          onPress={onRetryShare}
          accessibilityLabel="Retry Strava upload">
          Retry upload
        </Button>
      ) : null}

      <View style={styles.actions}>
        {!saved ? (
          <Button
            mode="contained"
            loading={saving}
            disabled={saving}
            onPress={() => onSave(effort)}
            accessibilityLabel="Save workout">
            Save
          </Button>
        ) : null}
        {!saved && canResume ? (
          <Button
            mode="contained"
            disabled={saving}
            onPress={onResume}
            accessibilityLabel="Resume workout">
            Resume
          </Button>
        ) : null}
        {!saved ? (
          <Button
            mode="outlined"
            textColor={theme.colors.error}
            disabled={saving}
            onPress={onDiscard}
            accessibilityLabel="Discard workout">
            Discard
          </Button>
        ) : (
          <Button mode="contained" onPress={onDone} accessibilityLabel="Close summary">
            Done
          </Button>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    borderWidth: 1,
    padding: space.lg,
    gap: space.md,
  },
  summary: {
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    gap: space.sm,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: space.md,
  },
  effort: { gap: space.xs },
  effortRow: { flexDirection: 'row', gap: space.xs },
  effortOption: {
    flexGrow: 1,
    paddingHorizontal: space.xs,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shareToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
  },
  shareCopy: {
    flex: 1,
    gap: 2,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
  },
});
