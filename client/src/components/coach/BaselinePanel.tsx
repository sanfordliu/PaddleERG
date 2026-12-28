import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router, useIsFocused } from 'expo-router';
import { Button, Text, useTheme } from 'react-native-paper';
import {
  allBaselineTargets,
  baselineFromResult,
  heartRateGuidance,
  nextRetestAt,
  TRAINING_EFFORTS,
  workoutTotals,
  type Baseline,
  type BaselineResult,
  type BaselineSport,
  type TrainingEffort,
  type TrainingFeedback,
} from '@paddleerg/shared';
import { useAccountStore } from '@/src/account/accountStore';
import { AccountRequestError, accountApi, type BaselineAction } from '@/src/account/api';
import { useCoachingCache } from '@/src/account/coachingCache';
import { refreshCoachingTargets } from '@/src/account/coachingTargets';
import { usePendingStore } from '@/src/account/pendingStore';
import type { PlanState } from '@/src/account/plan';
import { ChoiceRow } from '@/src/components/workouts/ChoiceRow';
import { ageFromBirthYear, resolveMaxHr } from '@/src/metrics/bandDefaults';
import { formatPace } from '@/src/metrics/catalog';
import { useAthleteStore } from '@/src/store/athleteStore';
import { selectAuthUserId, useAuthStore } from '@/src/store/authStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import { STRAVA_SPORT_OPTIONS } from '@/src/strava/config';
import { space } from '@/src/theme';

export const EFFORT_LABELS: Record<TrainingEffort, string> = {
  easy: 'Easy',
  steady: 'Steady',
  threshold: 'Threshold',
  hard: 'Hard',
};

const PERCEIVED: Record<TrainingEffort, string> = {
  easy: 'Able to speak in full sentences',
  steady: 'Able to speak in short sentences',
  threshold: 'Hard, only a few words at a time',
  hard: 'Very hard, for short intervals',
};

export function sportName(sport: BaselineSport): string {
  return STRAVA_SPORT_OPTIONS.find((s) => s.value === sport)?.label ?? sport;
}

export function useKnownMaxHr(peak?: number | null): number | null {
  const manual = useAthleteStore((s) => s.hrZones.maxHr);
  const birthYear = useAthleteStore((s) => s.profile.birthYear);
  const measured = useTrainingStore((s) => s.bands.maxHr);
  if (manual != null) return manual;
  const hasAge = ageFromBirthYear(birthYear) != null;
  if (!measured && !hasAge && peak == null) return null;
  let value: number | null =
    measured || hasAge ? resolveMaxHr({ maxHr: null }, birthYear, measured) : null;
  if (peak != null && (value == null || peak > value)) value = peak;
  return value;
}

const date = (time: number) =>
  new Date(time).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

export function BaselineTargetTable({ baseline }: { baseline: Baseline }) {
  const theme = useTheme();
  const maxHr = useKnownMaxHr(baseline.peakHeartRateBpm);
  const targets = allBaselineTargets(baseline);
  const muted = { color: theme.colors.onSurfaceVariant };
  const easyDiffers =
    maxHr != null && baseline.easyHeartRateBpm != null && baseline.easyHeartRateBpm >= maxHr * 0.7;
  return (
    <View style={styles.list}>
      {TRAINING_EFFORTS.map((effort) => {
        const target = targets[effort];
        if (!target) return null;
        const parts = [
          `${formatPace(target.pace.lo)}–${formatPace(target.pace.hi)} /500m`,
          target.power ? `${target.power.lo}–${target.power.hi} W` : null,
          target.spm ? `${target.spm.lo}–${target.spm.hi} SPM` : null,
        ].filter(Boolean);
        const hr =
          effort === 'easy' && easyDiffers
            ? PERCEIVED.easy
            : (heartRateGuidance(effort, maxHr) ?? PERCEIVED[effort]);
        return (
          <View key={effort} style={[styles.target, { borderColor: theme.colors.outlineVariant }]}>
            <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
              {EFFORT_LABELS[effort]}
            </Text>
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurface }}>
              {parts.join(' · ')}
            </Text>
            <Text variant="bodySmall" style={muted}>
              {hr.includes('bpm') ? `Heart rate: ${hr}` : hr}
            </Text>
          </View>
        );
      })}
      <Text variant="bodySmall" style={muted}>
        Easy pace is a ceiling. Paddle slower if your breathing or heart rate feels too high.
        {baseline.protocol === 'beginner'
          ? ' Threshold and hard targets become available after a 4-minute best effort.'
          : ''}
      </Text>
      {baseline.easyHeartRateBpm != null ? (
        <Text variant="bodySmall" style={muted}>
          Your heart rate averaged {baseline.easyHeartRateBpm} bpm during comfortable paddling.
          {easyDiffers ? ' Use your breathing to judge easy paddling.' : ''}
        </Text>
      ) : null}
    </View>
  );
}

function useBaselineActions() {
  const userId = useAuthStore(selectAuthUserId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: (user: string) => Promise<unknown>) => {
    if (!userId || busy) return false;
    setBusy(true);
    setError(null);
    try {
      await work(userId);
      await accountApi.getPlan(userId);
      return true;
    } catch (e) {
      setError(
        e instanceof AccountRequestError ? e.message : 'Could not update your targets. Try again.'
      );
      return false;
    } finally {
      setBusy(false);
    }
  };
  return {
    busy,
    error,
    run,
    change: (action: BaselineAction) => run((user) => accountApi.changeBaseline(user, action)),
  };
}

/** Controls for the next planned workout: switch tests, skip, or schedule a retest. */
export function BaselinePlanChoices({
  plan,
  proposed = false,
  onChange,
  disabled = false,
}: {
  plan: PlanState;
  proposed?: boolean;
  onChange?: (plan: PlanState) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const userId = useAuthStore(selectAuthUserId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const beginner = useAthleteStore((s) => s.profile.fitnessLevel === 'beginner');
  const view = useCoachingCache((s) => (s.userId === userId ? s.baseline : null));
  if (!plan.sport || !userId) return null;
  const next = plan.sessions[plan.accepted ? plan.nextIndex : 0];
  if (!next) return null;
  const test = next.workout.coaching?.test;
  const baseline = plan.baseline ?? null;
  const sport = plan.sport;

  const act = async (action: 'skip' | 'gentle' | 'standard' | 'retest') => {
    setBusy(true);
    setError(null);
    try {
      const result = await accountApi.changePlanBaseline(userId, action, proposed);
      onChange?.(result.plan);
    } catch (e) {
      setError(
        e instanceof AccountRequestError ? e.message : 'Could not change the plan. Try again.'
      );
    } finally {
      setBusy(false);
    }
  };
  const off = busy || disabled;
  const early = view?.earlyRetest[sport];
  const upgrade = view?.canUpgrade[sport];
  const button = (label: string, action: 'skip' | 'gentle' | 'standard' | 'retest') => (
    <Button mode="text" compact disabled={off} onPress={() => void act(action)}>
      {label}
    </Button>
  );

  if (test) {
    return (
      <View style={styles.list}>
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          {test === 'beginner'
            ? `A gentle ${Math.round(((workoutTotals(next.workout).seconds ?? 960) / 60) * 100) / 100}-minute workout sets your initial targets.`
            : `A ${Math.round(((workoutTotals(next.workout).seconds ?? 960) / 60) * 100) / 100}-minute workout with a 4-minute best effort sets your training targets.` }
        </Text>
        <View style={styles.actions}>
          {test === 'standard' ? button('Use gentle test', 'gentle') : null}
          {test === 'beginner' && (!beginner || upgrade)
            ? button('Use 4-minute test', 'standard')
            : null}
          {button(baseline ? 'Skip test' : 'Skip and train by effort', 'skip')}
        </View>
        {error ? <Text style={{ color: theme.colors.error }}>{error}</Text> : null}
      </View>
    );
  }

  if (proposed) {
    return (
      <View style={styles.list}>
        {baseline ? (
          <>
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
              This plan uses your {sportName(sport)} baseline from {date(baseline.testedAt)}.
            </Text>
            <View style={styles.actions}>{button('Retest first', 'retest')}</View>
          </>
        ) : plan.skippedBaseline ? (
          <>
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
              You will train by perceived effort.
            </Text>
            <View style={styles.actions}>{button('Take baseline test', 'retest')}</View>
          </>
        ) : null}
        {error ? <Text style={{ color: theme.colors.error }}>{error}</Text> : null}
      </View>
    );
  }

  if (!baseline || early || upgrade) {
    return (
      <View style={styles.list}>
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          {!baseline
            ? 'Train by perceived effort until you complete a baseline test.'
            : (early ?? 'You have completed enough workouts to try the 4-minute best effort.')}
        </Text>
        <View style={styles.actions}>
          {button(
            !baseline ? 'Take baseline test' : upgrade ? 'Take 4-minute test' : 'Retest now',
            'retest'
          )}
        </View>
        {error ? <Text style={{ color: theme.colors.error }}>{error}</Text> : null}
      </View>
    );
  }
  return null;
}

type Answer = '' | 'yes' | 'no';

function PendingResult({
  result,
  previous,
}: {
  result: BaselineResult;
  previous: Baseline | null;
}) {
  const theme = useTheme();
  const actions = useBaselineActions();
  const [best, setBest] = useState<Answer>('');
  const [talk, setTalk] = useState<Answer>('');
  const [stages, setStages] = useState<Answer[]>(['', '', '']);
  const muted = { color: theme.colors.onSurfaceVariant };
  const beginner = result.protocol === 'beginner';
  const main = beginner ? null : result.stages[1];

  let conversationalStage = -1;
  stages.forEach((answer, i) => {
    if (answer === 'yes') conversationalStage = i;
  });
  const feedback = beginner
    ? { conversationalStage }
    : { bestEffort: best === 'yes', conversational: talk === 'yes' };
  const answered = beginner ? stages.every((s) => s !== '') : best !== '' && talk !== '';
  const built = result.valid && answered ? baselineFromResult(result, feedback) : null;

  const retry = () =>
    actions.run(async (user) => {
      const { plan } = await accountApi.getPlan(user);
      if (plan?.sport === result.sport && plan.sessions[plan.nextIndex]) {
        const next = plan.sessions[plan.nextIndex];
        if (!next.workout.coaching?.test) {
          await accountApi.changePlanBaseline(user, 'retest');
        }
        const wanted = beginner ? 'beginner' : 'standard';
        const current = (await accountApi.getPlan(user)).plan;
        const currentTest = current?.sessions[current.nextIndex]?.workout.coaching?.test;
        if (currentTest && currentTest !== wanted) {
          await accountApi.changePlanBaseline(user, wanted === 'beginner' ? 'gentle' : 'standard');
        }
      }
      await accountApi.changeBaseline(user, {
        action: 'dismiss',
        workoutId: result.workoutId,
      });
    });

  const yesNo = [
    { value: 'yes', label: 'Yes' },
    { value: 'no', label: 'No' },
  ] as const;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.primary,
        },
      ]}
    >
      <Text variant="titleMedium" style={styles.bold}>
        {result.valid ? 'Review your baseline test' : 'Baseline test could not set targets'}
      </Text>
      {!result.valid ? (
        <>
          <Text variant="bodyMedium">{result.problem}</Text>
          <Text variant="bodyMedium" style={muted}>
            Your workout is saved.{' '}
            {previous
              ? 'Your previous targets are still in use.'
              : 'You can train by perceived effort.'}{' '}
            Retry after you recover.
          </Text>
        </>
      ) : (
        <>
          {main ? (
            <Text variant="bodyMedium">
              {[
                `${Math.round(main.distanceMeters)} m in 4 minutes`,
                main.speed ? `${formatPace(500 / main.speed)} /500m` : null,
                main.powerWatts != null ? `${Math.round(main.powerWatts)} W` : null,
                main.spm != null ? `${Math.round(main.spm)} SPM` : null,
                result.peakHeartRateBpm != null
                  ? `peak ${Math.round(result.peakHeartRateBpm)} bpm`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          ) : null}
          {beginner ? (
            <>
              <Text variant="bodyMedium">
                Were you able to speak in full sentences during each stage?
              </Text>
              {result.stages.map((stage, i) => (
                <View key={i} style={styles.list}>
                  <Text variant="labelLarge">
                    Stage {i + 1}
                    {stage.speed ? ` · ${formatPace(500 / stage.speed)} /500m` : ''}
                  </Text>
                  <ChoiceRow<Answer>
                    label={`Stage ${i + 1} conversational`}
                    value={stages[i]}
                    options={yesNo}
                    onChange={(value) =>
                      setStages((cur) => cur.map((s, j) => (j === i ? value : s)))
                    }
                  />
                </View>
              ))}
            </>
          ) : (
            <>
              <Text variant="bodyMedium">Was the 4-minute effort your best?</Text>
              <ChoiceRow<Answer>
                label="Best effort"
                value={best}
                options={yesNo}
                onChange={setBest}
              />
              <Text variant="bodyMedium">
                Could you speak in full sentences during the comfortable warm-up?
              </Text>
              <ChoiceRow<Answer>
                label="Conversational warm-up"
                value={talk}
                options={yesNo}
                onChange={setTalk}
              />
            </>
          )}
          {built?.ok ? (
            <View style={styles.list}>
              <Text variant="titleSmall">Proposed targets</Text>
              {built.baseline.cautious ? (
                <Text variant="bodyMedium" style={muted}>
                  These are cautious starting estimates because you held back.
                </Text>
              ) : null}
              {previous ? (
                <Text variant="bodyMedium" style={muted}>
                  {changeText(previous.thresholdSpeed, built.baseline.thresholdSpeed)}
                </Text>
              ) : null}
              <BaselineTargetTable baseline={built.baseline} />
            </View>
          ) : built && !built.ok ? (
            <Text variant="bodyMedium" style={{ color: theme.colors.error }}>
              {built.message}
            </Text>
          ) : null}
        </>
      )}
      {actions.error ? <Text style={{ color: theme.colors.error }}>{actions.error}</Text> : null}
      {built?.ok ? (
        <Button
          mode="contained"
          loading={actions.busy}
          disabled={actions.busy}
          onPress={() =>
            void actions.change({
              action: 'confirm',
              workoutId: result.workoutId,
              feedback,
            })
          }
        >
          Confirm targets
        </Button>
      ) : null}
      <View style={styles.actions}>
        {!result.valid || best === 'no' || (built && !built.ok) ? (
          <Button mode="outlined" disabled={actions.busy} onPress={() => void retry()}>
            Retry test next workout
          </Button>
        ) : null}
        <Button
          mode="text"
          disabled={actions.busy}
          onPress={() =>
            void actions.change({
              action: 'dismiss',
              workoutId: result.workoutId,
            })
          }
        >
          {previous ? 'Keep previous targets' : 'Dismiss'}
        </Button>
      </View>
    </View>
  );
}

function changeText(from: number, to: number): string {
  const percent = Math.round(((to - from) / from) * 1000) / 10;
  if (Math.abs(percent) < 0.1) return 'Your fitness estimate is unchanged.';
  return `Your fitness estimate is ${Math.abs(percent)}% ${percent > 0 ? 'higher' : 'lower'} than before.`;
}

/** Results and feedback that need the athlete's attention, shown on Home and in Coaching. */
export function BaselineReview() {
  const theme = useTheme();
  const userId = useAuthStore(selectAuthUserId);
  const live = useAccountStore((s) => s.live);
  const focused = useIsFocused();
  const cache = useCoachingCache();
  const actions = useBaselineActions();
  const uploading = usePendingStore((s) =>
    s.pending.some(
      (p) =>
        p.owner === userId &&
        p.workout.calculated != null &&
        'coached' in p.workout.calculated &&
        p.workout.calculated.coached === true
    )
  );

  useEffect(() => {
    if (focused && live && userId && !uploading) void refreshCoachingTargets(userId);
  }, [focused, live, userId, uploading]);

  if (!userId || !live) return null;
  const view = cache.userId === userId ? cache.baseline : null;
  const plan = cache.userId === userId ? cache.plan : null;
  const adjustments = view
    ? (Object.keys(view.pendingAdjustments) as BaselineSport[]).flatMap((sport) => {
        const adjustment = view.pendingAdjustments[sport];
        return adjustment ? [{ sport, adjustment }] : [];
      })
    : [];
  const feedback = view?.feedback ?? null;
  const showUpload = uploading && Boolean(plan?.sport);

  if (!showUpload && !view?.pending.length && !adjustments.length && !feedback) return null;

  const answer = (value: TrainingFeedback | null) => {
    if (feedback)
      void actions.change({
        action: 'feedback',
        workoutId: feedback.workoutId,
        feedback: value,
      });
  };

  return (
    <View style={styles.list}>
      {showUpload ? (
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          Saving your workout to your account. Your results will appear here when it is saved.
        </Text>
      ) : null}
      {view?.pending.map((result) => (
        <PendingResult
          key={result.workoutId}
          result={result}
          previous={view.baselines[result.sport] ?? null}
        />
      ))}
      {adjustments.map(({ sport, adjustment }) => (
        <View
          key={sport}
          style={[
            styles.card,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.outlineVariant,
            },
          ]}
        >
          <Text variant="titleSmall">Adjust your targets?</Text>
          <Text variant="bodyMedium">{adjustment.reason}</Text>
          <View style={styles.actions}>
            <Button
              mode="contained"
              disabled={actions.busy}
              onPress={() => void actions.change({ action: 'accept-adjustment', sport })}
            >
              Lower targets
            </Button>
            <Button
              mode="text"
              disabled={actions.busy}
              onPress={() => void actions.change({ action: 'decline-adjustment', sport })}
            >
              Keep current targets
            </Button>
          </View>
        </View>
      ))}
      {feedback && !view?.pending.length ? (
        <View
          style={[
            styles.card,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.outlineVariant,
            },
          ]}
        >
          <Text variant="titleSmall">How did {feedback.name} feel?</Text>
          <View style={styles.actions}>
            {(
              [
                ['easier', 'Easier than planned'],
                ['expected', 'As planned'],
                ['harder', 'Too hard'],
                ['tired', 'Tired, ill or different setup'],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                mode="outlined"
                compact
                disabled={actions.busy}
                onPress={() => answer(value)}
              >
                {label}
              </Button>
            ))}
            <Button mode="text" compact disabled={actions.busy} onPress={() => answer(null)}>
              Skip
            </Button>
          </View>
        </View>
      ) : null}
      {actions.error ? <Text style={{ color: theme.colors.error }}>{actions.error}</Text> : null}
    </View>
  );
}

/** Current baseline and its history in Settings → Coaching. */
export function BaselineSummary() {
  const theme = useTheme();
  const userId = useAuthStore(selectAuthUserId);
  const live = useAccountStore((s) => s.live);
  const selectedSport = useStravaStore((s) => s.sportType);
  const cache = useCoachingCache();
  const actions = useBaselineActions();
  const [details, setDetails] = useState(false);
  if (!userId || !live || cache.userId !== userId) return null;
  const plan = cache.plan?.accepted ? cache.plan : null;
  const sport: BaselineSport = plan?.sport ?? selectedSport;
  const view = cache.baseline;
  const baseline =
    plan?.sport && plan.baseline !== undefined ? plan.baseline : (view?.baselines[sport] ?? null);
  const history = view?.history[sport] ?? [];
  const canUndo = view?.undo[sport] === true;
  if (!baseline && !canUndo) return null;
  const muted = { color: theme.colors.onSurfaceVariant };
  const latest = history[history.length - 1];

  return (
    <View style={[styles.list, styles.summary]}>
      <Text variant="titleSmall" style={{ color: theme.colors.primary }}>
        Baseline · {sportName(sport)}
      </Text>
      {baseline ? (
        <>
          <Text variant="bodyMedium">
            From your{' '}
            {baseline.protocol === 'beginner' ? 'gentle baseline test' : '4-minute baseline test'}{' '}
            on {date(baseline.testedAt)}
            {baseline.ergometer ? ` (${baseline.ergometer})` : ''}.
          </Text>
          <Text variant="bodyMedium" style={muted}>
            {baseline.provisional ? 'Provisional targets. ' : ''}
            Next retest: {date(nextRetestAt(baseline))}.
          </Text>
          {latest ? (
            <Text variant="bodyMedium" style={muted}>
              {latest.reason}
            </Text>
          ) : null}
        </>
      ) : null}
      <View style={styles.actions}>
        {baseline ? (
          <Button mode="text" compact onPress={() => setDetails((v) => !v)}>
            {details ? 'Hide all targets' : 'Show all targets'}
          </Button>
        ) : null}
        {baseline ? (
          <Button
            mode="text"
            compact
            onPress={() =>
              router.push({
                pathname: '/history/[id]',
                params: { id: baseline.workoutId },
              })
            }
          >
            View test
          </Button>
        ) : null}
        {baseline &&
        plan?.sport &&
        plan.sessions[plan.nextIndex] &&
        !plan.sessions[plan.nextIndex].workout.coaching?.test ? (
          <Button
            mode="text"
            compact
            disabled={actions.busy}
            onPress={() =>
              void actions.run((user) => accountApi.changePlanBaseline(user, 'retest'))
            }
          >
            Retest next workout
          </Button>
        ) : null}
        {canUndo ? (
          <Button
            mode="text"
            compact
            disabled={actions.busy}
            onPress={() => void actions.change({ action: 'undo', sport })}
          >
            Undo last change
          </Button>
        ) : null}
      </View>
      {details && baseline ? (
        <>
          <BaselineTargetTable baseline={baseline} />
          {history.length > 1 ? (
            <View style={styles.list}>
              <Text variant="titleSmall">Changes</Text>
              {[...history].reverse().map((change, i) => (
                <Text key={`${change.at}-${i}`} variant="bodySmall" style={muted}>
                  {date(change.at)}: {change.reason}
                </Text>
              ))}
            </View>
          ) : null}
        </>
      ) : null}
      {actions.error ? <Text style={{ color: theme.colors.error }}>{actions.error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: space.sm },
  summary: { marginHorizontal: space.md, marginBottom: space.md },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.xs,
  },
  card: { borderWidth: 1, borderRadius: 16, padding: space.md, gap: space.sm },
  target: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: space.sm,
    gap: 2,
  },
  bold: { fontWeight: '700' },
});
