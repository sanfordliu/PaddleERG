import {
  analyzeBaseline,
  analyzeTraining,
  BASELINE_DAY_MS,
  BASELINE_SPORTS,
  baselineFromResult,
  comparableTraining,
  isBaselineSport,
  isBaselineTest,
  reviewBaselineTraining,
  type Baseline,
  type BaselineChange,
  type BaselineFeedback,
  type BaselineResult,
  type BaselineSample,
  type BaselineSource,
  type BaselineSport,
  type BaselineTraining,
  type BaselineView,
  type StructuredWorkout,
  type TrainingFeedback,
} from '@paddleerg/shared';
import { AccountError } from '../account/errors';
import { BASELINE_KEY, getAccountStore, type SavedWorkoutSummary } from '../account/store';

type PerSport<T> = Partial<Record<BaselineSport, T>>;

export interface BaselineState {
  baselines: PerSport<Baseline>;
  pending: BaselineResult[];
  pendingAdjustments: PerSport<{ baseline: Baseline; reason: string }>;
  history: PerSport<BaselineChange[]>;
  undo: PerSport<{ previous: Baseline | null }>;
  training: BaselineTraining[];
  processed: string[];
  hard: { workoutId: string; startedAt: number }[];
  /** Latest comparable-or-different workout for each sport, used to offer an earlier retest. */
  latest: PerSport<{
    startedAt: number;
    endedAt: number;
    ergometer: string | null;
    breakBefore: boolean;
  }>;
}

const empty = (): BaselineState => ({
  baselines: {},
  pending: [],
  pendingAdjustments: {},
  history: {},
  undo: {},
  training: [],
  processed: [],
  hard: [],
  latest: {},
});

export async function readBaselineState(
  userId: string
): Promise<{ state: BaselineState; version: number | null }> {
  const doc = await getAccountStore().getJsonDocument(userId, BASELINE_KEY);
  return {
    state: doc ? { ...empty(), ...(doc.data as BaselineState) } : empty(),
    version: doc?.version ?? null,
  };
}

async function mutate<T>(
  userId: string,
  update: (state: BaselineState) => T
): Promise<{ state: BaselineState; result: T }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { state, version } = await readBaselineState(userId);
    const before = JSON.stringify(state);
    const result = update(state);
    if (JSON.stringify(state) === before) return { state, result };
    try {
      await getAccountStore().putJsonDocument(userId, BASELINE_KEY, state, version);
      return { state, result };
    } catch (error) {
      if (!(error instanceof AccountError) || error.code !== 'document_conflict') throw error;
    }
  }
  throw new AccountError(
    409,
    'document_conflict',
    'Someone else changed your targets. Reload and try again'
  );
}

function applyBaseline(
  state: BaselineState,
  sport: BaselineSport,
  next: Baseline,
  reason: string,
  now: number
): void {
  const previous = state.baselines[sport] ?? null;
  state.undo[sport] = { previous };
  state.baselines[sport] = next;
  delete state.pendingAdjustments[sport];
  state.history[sport] = [
    ...(state.history[sport] ?? []),
    {
      at: now,
      reason,
      fromThresholdSpeed: previous?.thresholdSpeed ?? null,
      toThresholdSpeed: next.thresholdSpeed,
    },
  ].slice(-30);
}

function review(state: BaselineState, now: number): void {
  for (const sport of BASELINE_SPORTS) {
    const baseline = state.baselines[sport];
    if (!baseline) continue;

    // A later sustained effort that agrees with the estimate confirms a provisional 4-minute result.
    if (baseline.provisional && baseline.protocol === 'standard' && !baseline.cautious) {
      const confirmed = state.training.some((w) => {
        if (!comparableTraining(baseline, w) || !w.longSpeed) return false;
        const estimate = w.longSpeed / (1 + 40 / 600);
        return Math.abs(estimate - baseline.thresholdSpeed) / baseline.thresholdSpeed <= 0.05;
      });
      if (confirmed) state.baselines[sport] = { ...baseline, provisional: false };
    }

    if (state.pendingAdjustments[sport]) continue;
    const current = state.baselines[sport]!;
    const adjustment = reviewBaselineTraining(current, state.training, now);
    if (!adjustment) continue;
    if (adjustment.confirm) {
      state.pendingAdjustments[sport] = {
        baseline: adjustment.baseline,
        reason: adjustment.reason,
      };
    } else {
      applyBaseline(state, sport, adjustment.baseline, adjustment.reason, now);
    }
  }
}

interface StoredDetail {
  pauses?: { startedAt: number; endedAt: number }[];
  structured?: {
    workout: StructuredWorkout;
    steps: BaselineSource['steps'];
  } | null;
}

async function sourceOf(
  userId: string,
  workout: SavedWorkoutSummary,
  detail: StoredDetail
): Promise<BaselineSource | null> {
  if (!detail.structured) return null;
  const store = getAccountStore();
  const samples: BaselineSample[] = [];
  for (let i = 0; i < workout.sampleChunks; i++) {
    const chunk = await store.getSamples(userId, workout.id, i);
    chunk.t.forEach((t, index) => {
      samples.push({
        t,
        elapsedSeconds: chunk.elapsedSeconds?.[index],
        distanceMeters: chunk.distanceMeters?.[index],
        strokeRateSpm: chunk.strokeRateSpm?.[index],
        instantaneousPaceSecondsPer500m: chunk.instantaneousPaceSecondsPer500m?.[index],
        instantaneousPowerWatts: chunk.instantaneousPowerWatts?.[index],
        heartRateBpm: chunk.heartRateBpm?.[index],
        resistanceLevel: chunk.resistanceLevel?.[index],
      });
    });
  }
  return {
    workout: detail.structured.workout,
    steps: detail.structured.steps,
    startedAt: workout.summary.startedAt,
    pauses: detail.pauses ?? [],
    samples,
  };
}

function isCoached(workout: SavedWorkoutSummary): boolean {
  return (workout.calculated as { coached?: unknown } | null)?.coached === true;
}

/** Records a saved workout once. The server measures the designated steps from stored samples. */
export async function processBaselineWorkout(
  userId: string,
  id: string,
  now = Date.now()
): Promise<void> {
  const store = getAccountStore();
  const workout = await store.getWorkout(userId, id);
  if (workout.summary.source !== 'paddleerg') return;
  const detail = workout.detail as StoredDetail | null;
  const coaching = detail?.structured?.workout.coaching;
  const { state } = await readBaselineState(userId);
  if (state.processed.includes(id)) return;

  const sportValue = coaching?.sport ?? workout.summary.sportType;
  if (!isBaselineSport(sportValue)) return;
  const sport = sportValue;

  // Unplanned workouts only help detect a break or a change of ergometer.
  if (!coaching && !state.baselines[sport]) return;

  let test: BaselineResult | null = null;
  let training: BaselineTraining | null = null;
  if (coaching && detail) {
    const source = await sourceOf(userId, workout, detail);
    if (source && isBaselineTest(source.workout)) {
      test = analyzeBaseline(source, {
        workoutId: id,
        sport,
        endedAt: workout.summary.endedAt,
        ergometer: workout.summary.ergName,
        resistanceLevel: workout.summary.resistanceLevel,
      });
      if (test && (workout.excludedFromBands || workout.summary.totalsFrom === 'unverified')) {
        test = {
          ...test,
          valid: false,
          problem: 'This workout is excluded from setting targets.',
        };
      }
    } else if (source) {
      const effort = (
        workout.calculated as {
          effort?: {
            bestSpeed?: Record<string, number>;
            peakHr?: number | null;
          };
        } | null
      )?.effort;
      training = {
        workoutId: id,
        name: source.workout.name,
        sport,
        startedAt: workout.summary.startedAt,
        endedAt: workout.summary.endedAt,
        timeZone: workout.summary.timeZone,
        ergometer: workout.summary.ergName,
        resistanceLevel: workout.summary.resistanceLevel,
        segments: analyzeTraining(source),
        feedback: null,
        excluded: workout.excludedFromBands || workout.summary.totalsFrom === 'unverified',
        longSpeed: effort?.bestSpeed?.['600'] ?? null,
        peakHeartRateBpm: effort?.peakHr ?? null,
      };
    }
  }

  await mutate(userId, (next) => {
    if (next.processed.includes(id)) return;
    next.processed = [...next.processed, id].slice(-200);

    const previous = next.latest[sport];
    const baseline = next.baselines[sport];
    const lastEnd = previous?.endedAt ?? baseline?.testedAt;
    if (!previous || workout.summary.endedAt >= previous.endedAt) {
      next.latest[sport] = {
        startedAt: workout.summary.startedAt,
        endedAt: workout.summary.endedAt,
        ergometer: workout.summary.ergName,
        breakBefore:
          !test &&
          ((lastEnd != null && workout.summary.startedAt - lastEnd >= 14 * BASELINE_DAY_MS) ||
            Boolean(previous?.breakBefore)),
      };
    }

    if (test) {
      if (test.hard) {
        next.hard = [...next.hard, { workoutId: id, startedAt: test.startedAt }].slice(-50);
      }
      next.pending = next.pending.filter((p) => p.sport !== sport);
      const current = next.baselines[sport];
      if (current && test.endedAt < current.testedAt) return;

      // A small change from a comparable retest applies on its own.
      if (
        current &&
        test.valid &&
        current.protocol === 'standard' &&
        test.protocol === 'standard'
      ) {
        const built = baselineFromResult(test);
        if (
          built.ok &&
          Math.abs(built.baseline.thresholdSpeed - current.thresholdSpeed) /
            current.thresholdSpeed <=
            0.03
        ) {
          applyBaseline(
            next,
            sport,
            built.baseline,
            'Retest completed. Your targets were updated from the new result.',
            now
          );
          return;
        }
      }
      next.pending.push(test);
      return;
    }

    if (training) {
      next.training = [...next.training, training].sort((a, b) => a.endedAt - b.endedAt).slice(-60);
      const current = next.baselines[sport];
      if (
        current &&
        comparableTraining(current, training) &&
        training.peakHeartRateBpm != null &&
        training.peakHeartRateBpm > (current.peakHeartRateBpm ?? 0)
      ) {
        next.baselines[sport] = {
          ...current,
          peakHeartRateBpm: training.peakHeartRateBpm,
        };
      }
      review(next, now);
    }
  });
}

/** Picks up coached workouts whose upload finished before their results were recorded. */
async function reconcile(userId: string, now: number): Promise<void> {
  const store = getAccountStore();
  const [{ state }, listed] = await Promise.all([
    readBaselineState(userId),
    store.listWorkouts(userId, 10),
  ]);
  const missing = listed.workouts
    .filter((w) => isCoached(w) && !state.processed.includes(w.id))
    .reverse();
  for (const workout of missing) {
    await processBaselineWorkout(userId, workout.id, now);
  }
}

export async function refreshBaselines(userId: string, now = Date.now()): Promise<BaselineState> {
  const { state } = await readBaselineState(userId);
  if (!Object.keys(state.baselines).length) return state;
  const result = await mutate(userId, (next) => review(next, now));
  return result.state;
}

export async function readBaselineView(userId: string, now = Date.now()): Promise<BaselineView> {
  await reconcile(userId, now);
  const state = await refreshBaselines(userId, now);
  const undo: BaselineView['undo'] = {};
  const earlyRetest: BaselineView['earlyRetest'] = {};
  const canUpgrade: BaselineView['canUpgrade'] = {};
  const pendingAdjustments: BaselineView['pendingAdjustments'] = {};

  let recentCount: number | null = null;
  for (const sport of BASELINE_SPORTS) {
    const baseline = state.baselines[sport];
    undo[sport] = state.undo[sport] != null;
    const adjustment = state.pendingAdjustments[sport];
    if (adjustment) {
      pendingAdjustments[sport] = {
        reason: adjustment.reason,
        thresholdSpeed: adjustment.baseline.thresholdSpeed,
      };
    }
    if (!baseline) continue;
    const latest = state.latest[sport];
    const lastEnd = Math.max(baseline.testedAt, latest?.endedAt ?? 0);
    if (now - lastEnd >= 14 * BASELINE_DAY_MS || latest?.breakBefore) {
      earlyRetest[sport] =
        'You took a break of two weeks or more. A retest can update your targets.';
    } else if (baseline.ergometer && latest?.ergometer && baseline.ergometer !== latest.ergometer) {
      earlyRetest[sport] = 'You used a different ergometer. A retest can set targets for it.';
    }
    if (baseline.protocol === 'beginner') {
      if (recentCount == null) {
        const listed = await getAccountStore().listWorkouts(userId, 20);
        recentCount = listed.workouts.filter(
          (w) =>
            w.summary.source === 'paddleerg' &&
            !w.excludedFromBands &&
            w.summary.startedAt >= now - 30 * BASELINE_DAY_MS
        ).length;
      }
      canUpgrade[sport] = recentCount >= 3;
    }
  }

  const latestTraining = state.training[state.training.length - 1];
  const feedback =
    latestTraining &&
    !latestTraining.feedbackDone &&
    now - latestTraining.endedAt < 3 * BASELINE_DAY_MS &&
    state.baselines[latestTraining.sport]
      ? { workoutId: latestTraining.workoutId, name: latestTraining.name }
      : null;

  return {
    baselines: state.baselines,
    pending: state.pending,
    pendingAdjustments,
    history: state.history,
    undo,
    earlyRetest,
    feedback,
    canUpgrade,
  };
}

export type BaselineAction =
  | { action: 'confirm'; workoutId: string; feedback?: BaselineFeedback }
  | { action: 'dismiss'; workoutId: string }
  | { action: 'undo'; sport: BaselineSport }
  | { action: 'accept-adjustment' | 'decline-adjustment'; sport: BaselineSport }
  | {
      action: 'feedback';
      workoutId: string;
      feedback: TrainingFeedback | null;
    };

export async function changeBaseline(
  userId: string,
  input: BaselineAction,
  now = Date.now()
): Promise<BaselineView> {
  await mutate(userId, (state) => {
    switch (input.action) {
      case 'confirm': {
        const result = state.pending.find((p) => p.workoutId === input.workoutId);
        if (!result)
          throw new AccountError(
            404,
            'not_found',
            'This test result is no longer waiting for review'
          );
        const built = baselineFromResult(result, input.feedback);
        if (!built.ok) throw new AccountError(400, 'invalid_request', built.message);
        const previous = state.baselines[result.sport];
        // Keep a higher sustained heart rate already measured; heart-rate zones stay stable.
        if (previous?.peakHeartRateBpm != null) {
          built.baseline.peakHeartRateBpm = Math.max(
            previous.peakHeartRateBpm,
            built.baseline.peakHeartRateBpm ?? 0
          );
        }
        applyBaseline(
          state,
          result.sport,
          built.baseline,
          previous
            ? 'Retest confirmed. Your targets were updated.'
            : 'Baseline test confirmed. Your plan now has personalized targets.',
          now
        );
        state.pending = state.pending.filter((p) => p.workoutId !== input.workoutId);
        break;
      }
      case 'dismiss':
        state.pending = state.pending.filter((p) => p.workoutId !== input.workoutId);
        break;
      case 'undo': {
        const undo = state.undo[input.sport];
        if (!undo)
          throw new AccountError(400, 'invalid_request', 'There is no target change to undo');
        const current = state.baselines[input.sport];
        if (undo.previous) {
          state.baselines[input.sport] = {
            ...undo.previous,
            evidenceAt: Math.max(undo.previous.evidenceAt, now),
            lastAdjustedAt: now,
          };
        } else {
          delete state.baselines[input.sport];
        }
        delete state.undo[input.sport];
        delete state.pendingAdjustments[input.sport];
        state.history[input.sport] = [
          ...(state.history[input.sport] ?? []),
          {
            at: now,
            reason: 'Previous target change undone.',
            fromThresholdSpeed: current?.thresholdSpeed ?? null,
            toThresholdSpeed: undo.previous?.thresholdSpeed ?? current?.thresholdSpeed ?? 0,
          },
        ].slice(-30);
        break;
      }
      case 'accept-adjustment': {
        const adjustment = state.pendingAdjustments[input.sport];
        if (!adjustment) break;
        applyBaseline(
          state,
          input.sport,
          adjustment.baseline,
          'Your targets are 3% easier after three slower workouts.',
          now
        );
        break;
      }
      case 'decline-adjustment': {
        const baseline = state.baselines[input.sport];
        delete state.pendingAdjustments[input.sport];
        if (baseline) {
          state.baselines[input.sport] = {
            ...baseline,
            evidenceAt: now,
            lastAdjustedAt: now,
          };
        }
        break;
      }
      case 'feedback': {
        const workout = state.training.find((w) => w.workoutId === input.workoutId);
        if (!workout) throw new AccountError(404, 'not_found', 'Workout not found');
        workout.feedback = input.feedback;
        workout.feedbackDone = true;
        review(state, now);
        break;
      }
    }
  });
  return readBaselineView(userId, now);
}

/** Forget a deleted workout, and restore the earlier baseline when that workout created the current one. */
export async function forgetBaselineWorkout(userId: string, id: string): Promise<void> {
  const { state } = await readBaselineState(userId);
  const relevant =
    state.pending.some((p) => p.workoutId === id) ||
    state.training.some((w) => w.workoutId === id) ||
    state.hard.some((w) => w.workoutId === id) ||
    Object.values(state.baselines).some((b) => b?.workoutId === id);
  if (!relevant) return;
  await mutate(userId, (next) => {
    next.pending = next.pending.filter((p) => p.workoutId !== id);
    next.training = next.training.filter((w) => w.workoutId !== id);
    next.hard = next.hard.filter((w) => w.workoutId !== id);
    for (const sport of BASELINE_SPORTS) {
      if (next.baselines[sport]?.workoutId !== id) continue;
      const previous = next.undo[sport]?.previous;
      if (previous && previous.workoutId !== id) next.baselines[sport] = previous;
      else delete next.baselines[sport];
      delete next.undo[sport];
      delete next.pendingAdjustments[sport];
    }
  });
}

export async function updateBaselineWorkout(
  userId: string,
  id: string,
  changes: { excludedFromBands?: boolean; sportType?: string }
): Promise<void> {
  if (changes.excludedFromBands !== true && changes.sportType == null) return;
  const { state } = await readBaselineState(userId);
  if (
    !state.training.some((w) => w.workoutId === id) &&
    !state.pending.some((p) => p.workoutId === id)
  )
    return;
  await mutate(userId, (next) => {
    const training = next.training.find((w) => w.workoutId === id);
    if (
      training &&
      (changes.excludedFromBands || (changes.sportType && changes.sportType !== training.sport))
    ) {
      training.excluded = true;
    }
    next.pending = next.pending.filter(
      (p) =>
        p.workoutId !== id ||
        !(changes.excludedFromBands || (changes.sportType && changes.sportType !== p.sport))
    );
  });
}

export function recentBaseline(
  baseline: Baseline | null | undefined,
  now = Date.now()
): baseline is Baseline {
  return baseline != null && now - baseline.testedAt < 28 * BASELINE_DAY_MS;
}
