import {
  WORKOUT_FORMAT_VERSION,
  WORKOUT_LIMITS,
  type MetricRange,
  type StructuredWorkout,
  type TrainingEffort,
  type WorkoutStep,
} from './format';

export const BASELINE_DAY_MS = 86_400_000;
export const BASELINE_RETEST_DAYS = 28;
export const BASELINE_SPORTS = ['StandUpPaddling', 'Rowing', 'Canoeing', 'Kayaking'] as const;
export type BaselineSport = (typeof BASELINE_SPORTS)[number];
export type BaselineProtocol = 'standard' | 'beginner';

export const TRAINING_EFFORTS: readonly TrainingEffort[] = ['easy', 'steady', 'threshold', 'hard'];

export function isBaselineSport(value: unknown): value is BaselineSport {
  return typeof value === 'string' && (BASELINE_SPORTS as readonly string[]).includes(value);
}

export interface EffortTargets {
  pace: MetricRange;
  /** Planned pace, in seconds per 500 m. */
  planPace: number;
  power: MetricRange | null;
  spm: MetricRange | null;
}

export interface BaselineMeasurement {
  seconds: number;
  distanceMeters: number;
  speed: number | null;
  powerWatts: number | null;
  spm: number | null;
  heartRateBpm: number | null;
  resistanceLevel: number | null;
  completed: boolean;
  paused: boolean;
  distanceCoverage: number;
}

export interface BaselineResult {
  workoutId: string;
  sport: BaselineSport;
  protocol: BaselineProtocol;
  protocolVersion: 1;
  startedAt: number;
  endedAt: number;
  ergometer: string | null;
  resistanceLevel: number | null;
  /** Standard: warm-up and test. Beginner: the three progressive stages. */
  stages: BaselineMeasurement[];
  peakHeartRateBpm: number | null;
  valid: boolean;
  problem: string | null;
  hard: boolean;
}

export interface BaselineFeedback {
  /** Standard test: whether the 4 minutes were the athlete's best effort. */
  bestEffort?: boolean;
  /** Standard test: whether the comfortable warm-up was conversational. */
  conversational?: boolean;
  /** Beginner test: index of the fastest conversational stage, or -1 for none. */
  conversationalStage?: number;
}

export interface Baseline {
  sport: BaselineSport;
  protocol: BaselineProtocol;
  protocolVersion: 1;
  calculationVersion: 1;
  workoutId: string;
  testedAt: number;
  ergometer: string | null;
  resistanceLevel: number | null;
  /** Speed of the reference effort, in metres per second. */
  referenceSpeed: number;
  /** Current estimated threshold speed. For beginners, the easy speed divided by 0.85. */
  thresholdSpeed: number;
  distanceMeters: number;
  powerWatts: number | null;
  easySpm: number | null;
  testSpm: number | null;
  easyHeartRateBpm: number | null;
  peakHeartRateBpm: number | null;
  provisional: boolean;
  cautious: boolean;
  /** Personal stroke-rate offsets learned from later workouts. */
  spmAdjustments: Partial<Record<TrainingEffort, number>>;
  /** Only workouts after this time can adjust the baseline. */
  evidenceAt: number;
  lastAdjustedAt: number | null;
}

export interface BaselineChange {
  at: number;
  reason: string;
  fromThresholdSpeed: number | null;
  toThresholdSpeed: number;
}

export type TrainingFeedback = 'easier' | 'expected' | 'harder' | 'tired';

export interface BaselineView {
  baselines: Partial<Record<BaselineSport, Baseline>>;
  pending: BaselineResult[];
  pendingAdjustments: Partial<Record<BaselineSport, { reason: string; thresholdSpeed: number }>>;
  history: Partial<Record<BaselineSport, BaselineChange[]>>;
  undo: Partial<Record<BaselineSport, boolean>>;
  earlyRetest: Partial<Record<BaselineSport, string>>;
  /** Latest planned training workout that can receive feedback. */
  feedback: { workoutId: string; name: string } | null;
  /** Beginner baselines whose athlete can now take the 4-minute test. */
  canUpgrade: Partial<Record<BaselineSport, boolean>>;
}

interface ProtocolStep {
  seconds: number;
  rest?: boolean;
  instruction: string;
}

export const BASELINE_STEPS: Record<BaselineProtocol, readonly ProtocolStep[]> = {
  standard: [
    {
      seconds: 180,
      instruction: 'Paddle very easily and find a comfortable technique.',
    },
    {
      seconds: 240,
      instruction:
        'Paddle at a comfortable, steady rate. You should be able to speak in full sentences.',
    },
    {
      seconds: 60,
      rest: true,
      instruction: 'Rest. The 4-minute best effort is next.',
    },
    {
      seconds: 240,
      instruction:
        'Cover as much distance as possible. Start strongly but under control, hold an even pace, and use any remaining energy near the end.',
    },
    {
      seconds: 60,
      rest: true,
      instruction: 'Rest while your heart rate is recorded.',
    },
    { seconds: 180, instruction: 'Paddle easily to cool down.' },
  ],
  beginner: [
    {
      seconds: 180,
      instruction: 'Paddle very easily and find a comfortable technique.',
    },
    {
      seconds: 180,
      instruction: 'Paddle easily. You should be able to speak in full sentences.',
    },
    { seconds: 60, rest: true, instruction: 'Rest.' },
    {
      seconds: 180,
      instruction:
        'Paddle a little faster, at a comfortable effort where you can speak in short sentences.',
    },
    { seconds: 60, rest: true, instruction: 'Rest.' },
    {
      seconds: 180,
      instruction: 'Paddle steadily, keeping the effort controlled.',
    },
    { seconds: 120, instruction: 'Paddle easily to cool down.' },
  ],
};

export const BASELINE_MIN_SECONDS = 16 * 60;

/** Keeps the measured stages unchanged and uses additional time for easy paddling. */
function baselineSteps(protocol: BaselineProtocol, totalSeconds?: number): ProtocolStep[] {
  const steps = BASELINE_STEPS[protocol].map((step) => ({ ...step }));
  if (totalSeconds == null || totalSeconds <= BASELINE_MIN_SECONDS) return steps;
  const extra = Math.round(totalSeconds) - BASELINE_MIN_SECONDS;
  const warmUp = Math.min(10 * 60, Math.floor(extra / 3 / 60) * 60);
  steps[0].seconds += warmUp;
  const last = steps[steps.length - 1];
  last.seconds += extra - warmUp;
  last.instruction =
    'Continue paddling easily at a conversational pace. Gradually slow down at the end to cool down.';
  return steps;
}

export function baselineInstruction(
  workout: Pick<StructuredWorkout, 'blocks' | 'coaching'>,
  stepIndex: number
): string {
  const protocol = workout.coaching?.test;
  if (!protocol) return '';
  const steps = workout.blocks[0]?.steps ?? [];
  const total = steps.reduce((sum, step) => sum + (step.end.type === 'time' ? step.end.seconds : 0), 0);
  return baselineSteps(protocol, total)[stepIndex]?.instruction ?? '';
}

export function baselineWorkout(
  id: string,
  protocol: BaselineProtocol,
  sport: BaselineSport,
  retest = false,
  totalSeconds?: number
): StructuredWorkout {
  const name =
    protocol === 'beginner'
      ? retest
        ? 'Gentle baseline retest'
        : 'Gentle baseline test'
      : retest
        ? '4-minute retest'
        : '4-minute baseline test';
  return {
    version: WORKOUT_FORMAT_VERSION,
    id,
    name,
    blocks: [
      {
        repeat: 1,
        steps: baselineSteps(protocol, totalSeconds).map((step): WorkoutStep => ({
          kind: step.rest ? 'rest' : 'paddle',
          end: { type: 'time', seconds: step.seconds },
          target: null,
        })),
      },
    ],
    skipLastRest: false,
    coaching: { sport, test: protocol, ...(retest ? { retest: true } : {}) },
  };
}

/** True only for the unchanged test protocol. */
export function isBaselineTest(
  workout: Pick<StructuredWorkout, 'blocks' | 'coaching'> | null | undefined
): boolean {
  const protocol = workout?.coaching?.test;
  if (!workout || !protocol || !BASELINE_STEPS[protocol]) return false;
  if (workout.blocks.length !== 1 || workout.blocks[0].repeat !== 1) return false;
  const steps = workout.blocks[0].steps;
  const total = workout.blocks[0].steps.reduce(
    (sum, step) => sum + (step.end.type === 'time' ? step.end.seconds : 0),
    0
  );
  if (total > WORKOUT_LIMITS.seconds.max) return false;
  const expected = baselineSteps(protocol, total);
  return (
    steps.length === expected.length &&
    steps.every(
      (step, i) =>
        step.kind === (expected[i].rest ? 'rest' : 'paddle') &&
        step.end.type === 'time' &&
        step.end.seconds === expected[i].seconds &&
        step.target == null
    )
  );
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function average(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

export interface BaselineSample {
  t: number;
  elapsedSeconds?: number | null;
  distanceMeters?: number | null;
  strokeRateSpm?: number | null;
  instantaneousPaceSecondsPer500m?: number | null;
  instantaneousPowerWatts?: number | null;
  heartRateBpm?: number | null;
  resistanceLevel?: number | null;
}

export interface BaselineStepResult {
  outcome: 'completed' | 'skipped' | 'stopped';
  seconds: number;
  meters: number;
  averagePaceSecondsPer500m?: number | null;
  averageHeartRateBpm?: number | null;
}

export interface BaselineSource {
  workout: StructuredWorkout;
  steps: readonly BaselineStepResult[];
  startedAt: number;
  pauses: readonly { startedAt: number; endedAt: number }[];
  samples: readonly BaselineSample[];
}

const plausibleHr = (n: unknown): n is number => finite(n) && n >= 40 && n <= 220;

/** Active time of a clock reading, removing pauses before it. */
function activeAt(source: Pick<BaselineSource, 'startedAt' | 'pauses'>, t: number): number {
  let paused = 0;
  for (const p of source.pauses) {
    if (p.startedAt < t) paused += Math.max(0, Math.min(t, p.endedAt) - p.startedAt);
  }
  return (t - source.startedAt - paused) / 1000;
}

function measure(
  source: BaselineSource,
  index: number,
  spmFrom: 'last-two-minutes' | 'after-start' | 'after-minute' = 'after-minute'
): BaselineMeasurement {
  let start = 0;
  for (let i = 0; i < index; i++) start += source.steps[i]?.seconds ?? 0;
  const end = start + (source.steps[index]?.seconds ?? 0);
  return measureWindow(source, index, start, end, spmFrom);
}

function measureWindow(
  source: BaselineSource,
  index: number,
  start: number,
  end: number,
  spmFrom: 'last-two-minutes' | 'after-start' | 'after-minute'
): BaselineMeasurement {
  const result = source.steps[index];
  const seconds = Math.max(0, end - start);
  const paused = source.pauses.some((p) => {
    const at = activeAt(source, p.startedAt);
    return at > start + 0.5 && at < end - 0.5 && p.endedAt > p.startedAt;
  });

  const samples = source.samples.filter((s) => finite(s.elapsedSeconds));
  const within = samples.filter((s) => s.elapsedSeconds! >= start && s.elapsedSeconds! < end);

  let distance = 0;
  let covered = 0;
  let previous: BaselineSample | null = null;
  for (const sample of samples) {
    if (!finite(sample.distanceMeters)) continue;
    if (previous) {
      const a = previous.elapsedSeconds!;
      const b = sample.elapsedSeconds!;
      if (b <= a) continue;
      const overlap = Math.min(b, end) - Math.max(a, start);
      if (overlap > 0) {
        const gained = sample.distanceMeters - previous.distanceMeters!;
        const acrossPause = source.pauses.some(
          (p) => p.endedAt > previous!.t && p.startedAt < sample.t
        );
        if (b - a <= 5 && !acrossPause && gained >= 0 && gained / (b - a) <= 7.5) {
          covered += overlap;
          distance += (gained * overlap) / (b - a);
        }
      }
    }
    previous = sample;
  }

  // Some ergs report pace without a distance counter.
  if (!samples.some((s) => finite(s.distanceMeters))) {
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const a = s.elapsedSeconds!;
      const b = i + 1 < samples.length ? samples[i + 1].elapsedSeconds! : a;
      const pace = s.instantaneousPaceSecondsPer500m;
      if (b <= a || b - a > 5 || !finite(pace) || pace <= 0 || 500 / pace > 7.5) continue;
      const overlap = Math.min(b, end) - Math.max(a, start);
      if (overlap > 0) {
        covered += overlap;
        distance += (500 / pace) * overlap;
      }
    }
  }

  const coverage = seconds > 0 ? Math.min(1, covered / seconds) : 0;
  // Scale partial coverage so missing readings do not make the athlete look slower.
  const estimatedDistance = coverage > 0 ? distance / coverage : 0;
  const speed = seconds > 0 && estimatedDistance > 0 ? estimatedDistance / seconds : null;

  const duration = Math.max(1, Math.ceil(seconds));
  const enough = (values: number[]) => values.length >= duration * 0.8;
  const power = within
    .map((s) => s.instantaneousPowerWatts)
    .filter((v): v is number => finite(v) && v > 0 && v <= 2000);
  const spmStart =
    spmFrom === 'last-two-minutes'
      ? Math.max(start, end - 120)
      : spmFrom === 'after-start'
        ? start + 15
        : start;
  const spm = within
    .filter((s) => s.elapsedSeconds! >= spmStart)
    .map((s) => s.strokeRateSpm)
    .filter((v): v is number => finite(v) && v >= 5 && v <= 200);
  const hrStart = start + Math.min(60, seconds / 2);
  const hr = within
    .filter((s) => s.elapsedSeconds! >= hrStart)
    .map((s) => s.heartRateBpm)
    .filter(plausibleHr);
  const resistance = within.map((s) => s.resistanceLevel).filter(finite);

  const avgPower = enough(power) ? average(power) : null;
  const medSpm = spm.length >= Math.max(1, end - spmStart) * 0.8 ? median(spm) : null;
  const avgHr = hr.length >= Math.max(1, end - hrStart) * 0.8 ? average(hr) : null;

  return {
    seconds: Math.round(seconds * 10) / 10,
    distanceMeters: Math.round(estimatedDistance * 10) / 10,
    speed: speed == null ? null : Math.round(speed * 10000) / 10000,
    powerWatts: avgPower == null ? null : Math.round(avgPower * 10) / 10,
    spm: medSpm == null ? null : Math.round(medSpm * 10) / 10,
    heartRateBpm: avgHr == null ? null : Math.round(avgHr),
    resistanceLevel: median(resistance),
    completed: result?.outcome === 'completed',
    paused,
    distanceCoverage: Math.round(coverage * 1000) / 1000,
  };
}

/** Highest heart rate held for 10 seconds. */
function heldPeak(samples: readonly BaselineSample[], start: number, end: number): number | null {
  const hr = samples
    .filter(
      (s) => finite(s.elapsedSeconds) && s.elapsedSeconds! >= start && s.elapsedSeconds! <= end
    )
    .map((s) => ({ second: s.elapsedSeconds!, bpm: s.heartRateBpm }));
  let peak: number | null = null;
  for (let i = 0; i < hr.length; i++) {
    if (!plausibleHr(hr[i].bpm)) continue;
    let low = hr[i].bpm as number;
    for (let j = i + 1; j < hr.length; j++) {
      const value = hr[j].bpm;
      if (!plausibleHr(value) || hr[j].second - hr[j - 1].second > 5) break;
      low = Math.min(low, value);
      if (hr[j].second - hr[i].second >= 10) {
        if (peak == null || low > peak) peak = low;
        break;
      }
    }
  }
  return peak;
}

function stageProblem(stage: BaselineMeasurement | undefined, expected: number): string | null {
  if (!stage || !stage.completed || stage.seconds < expected - 0.5) {
    return 'The measured part of the test was not completed.';
  }
  if (stage.paused) return 'You paused during the measured part of the test.';
  if (stage.distanceCoverage < 0.8 || stage.speed == null || stage.speed <= 0) {
    return 'There was not enough distance data to set your targets.';
  }
  const pace = 500 / stage.speed;
  if (pace < 50 || pace > 1100)
    return 'The recorded distance could not be used to set your targets.';
  return null;
}

export function analyzeBaseline(
  source: BaselineSource,
  meta: {
    workoutId: string;
    sport: BaselineSport;
    endedAt: number;
    ergometer: string | null;
    resistanceLevel: number | null;
  }
): BaselineResult | null {
  if (!isBaselineTest(source.workout)) return null;
  const protocol = source.workout.coaching!.test!;
  const indices = protocol === 'standard' ? [1, 3] : [1, 3, 5];
  const stages = indices.map((index, i) =>
    measure(
      source,
      index,
      protocol === 'standard' ? (i === 0 ? 'last-two-minutes' : 'after-start') : 'last-two-minutes'
    )
  );
  let problem: string | null = null;
  if (protocol === 'standard') {
    problem = stageProblem(stages[1], 240);
  } else {
    const validStages = stages.filter((s) => stageProblem(s, 180) == null);
    if (!validStages.length)
      problem = stageProblem(stages[0], 180) ?? 'The test did not record usable data.';
  }
  const main =
    protocol === 'standard'
      ? stages[1]
      : ([...stages].reverse().find((s) => s.speed != null) ?? stages[0]);
  let testStart = 0;
  for (let i = 0; i < 3; i++) testStart += source.steps[i]?.seconds ?? 0;
  const testEnd = testStart + (source.steps[3]?.seconds ?? 0);
  const peak =
    protocol === 'standard'
      ? heldPeak(source.samples, testStart, testEnd + (source.steps[4]?.seconds ?? 0))
      : heldPeak(
          source.samples,
          0,
          source.steps.reduce((n, s) => n + s.seconds, 0)
        );
  return {
    workoutId: meta.workoutId,
    sport: meta.sport,
    protocol,
    protocolVersion: 1,
    startedAt: source.startedAt,
    endedAt: meta.endedAt,
    ergometer: meta.ergometer,
    resistanceLevel: main?.resistanceLevel ?? meta.resistanceLevel,
    stages,
    peakHeartRateBpm: peak,
    valid: problem == null,
    problem,
    // A maximal effort counts as hard even when the athlete stopped early, once it began.
    hard: protocol === 'standard' && (source.steps[3]?.seconds ?? 0) >= 30,
  };
}

/** Builds a baseline from a valid result, or returns a message explaining why it cannot. */
export function baselineFromResult(
  result: BaselineResult,
  feedback: BaselineFeedback = {}
): { ok: true; baseline: Baseline } | { ok: false; message: string } {
  if (!result.valid)
    return {
      ok: false,
      message: result.problem ?? 'This test cannot set targets.',
    };
  let main: BaselineMeasurement;
  let easy: BaselineMeasurement | null;
  let thresholdSpeed: number;
  let cautious = false;

  if (result.protocol === 'standard') {
    easy = result.stages[0] ?? null;
    main = result.stages[1];
    if (!main?.speed) return { ok: false, message: 'This test cannot set targets.' };
    cautious = feedback.bestEffort === false;
    thresholdSpeed = (main.speed / (1 + 40 / 240)) * (cautious ? 0.95 : 1);
    if (feedback.conversational === false) easy = null;
  } else {
    let chosen = feedback.conversationalStage;
    if (chosen == null) {
      // The first measured stage asks the athlete to paddle easily.
      chosen = result.stages.findIndex((s) => stageProblem(s, 180) == null);
    }
    if (chosen < 0) {
      return {
        ok: false,
        message:
          'None of the stages felt conversational. Retry the gentle test at a slower pace after you recover.',
      };
    }
    const candidates = result.stages
      .slice(0, chosen + 1)
      .filter((s) => stageProblem(s, 180) == null && s.speed != null);
    if (!candidates.length) {
      return {
        ok: false,
        message: 'The selected stage did not record enough data. Choose another stage or retry.',
      };
    }
    main = candidates.reduce((fastest, s) => (s.speed! > fastest.speed! ? s : fastest));
    easy = main;
    thresholdSpeed = main.speed! / 0.85;
  }

  const pace = 500 / thresholdSpeed;
  if (
    !Number.isFinite(pace) ||
    pace < WORKOUT_LIMITS.secondsPer500m.min ||
    pace > WORKOUT_LIMITS.secondsPer500m.max
  ) {
    return {
      ok: false,
      message: 'The recorded pace is outside the range the app can use for targets.',
    };
  }
  return {
    ok: true,
    baseline: {
      sport: result.sport,
      protocol: result.protocol,
      protocolVersion: 1,
      calculationVersion: 1,
      workoutId: result.workoutId,
      testedAt: result.endedAt,
      ergometer: result.ergometer,
      resistanceLevel: result.resistanceLevel,
      referenceSpeed: main.speed!,
      thresholdSpeed,
      distanceMeters: Math.round(main.distanceMeters),
      powerWatts: main.powerWatts,
      easySpm: easy?.spm ?? null,
      testSpm: main.spm,
      easyHeartRateBpm: easy?.heartRateBpm ?? null,
      peakHeartRateBpm: result.peakHeartRateBpm,
      provisional: true,
      cautious,
      spmAdjustments: {},
      evidenceAt: result.endedAt,
      lastAdjustedAt: null,
    },
  };
}

const ZONES: Record<TrainingEffort, { from: number; to: number; mid: number }> = {
  easy: { from: 0.8, to: 0.9, mid: 0.85 },
  steady: { from: 0.9, to: 0.96, mid: 0.93 },
  threshold: { from: 0.96, to: 1.02, mid: 0.99 },
  hard: { from: 1.02, to: 1.1, mid: 1.06 },
};

const FALLBACK_SPM: Record<TrainingEffort, number> = {
  easy: 0.7,
  steady: 0.8,
  threshold: 0.87,
  hard: 0.93,
};

export function thresholdPaceOf(baseline: Pick<Baseline, 'thresholdSpeed'>): number {
  return clamp(Math.round(500 / baseline.thresholdSpeed), 60, 900);
}

/** Targets for one effort. Beginners have no Threshold or Hard targets until a maximal test. */
export function baselineTargets(baseline: Baseline, effort: TrainingEffort): EffortTargets | null {
  const beginner = baseline.protocol === 'beginner';
  if (beginner && (effort === 'threshold' || effort === 'hard')) return null;

  let zone = ZONES[effort];
  if (beginner) {
    // Steady is 4% faster than the conversational easy stage.
    zone =
      effort === 'easy'
        ? { from: 0.85 * 0.95, to: 0.85 * 1.02, mid: 0.85 }
        : { from: 0.85 * 1.02, to: 0.85 * 1.06, mid: 0.85 * 1.04 };
  }
  const speed = (share: number) => baseline.thresholdSpeed * share;
  const pace = (share: number) => clamp(Math.round(500 / speed(share)), 60, 900);

  let power: MetricRange | null = null;
  if (baseline.powerWatts != null && baseline.powerWatts > 0) {
    const watts = (share: number) =>
      clamp(
        Math.round(baseline.powerWatts! * (speed(share) / baseline.referenceSpeed) ** 3),
        1,
        2000
      );
    power = { lo: watts(zone.from), hi: watts(zone.to) };
  }

  let spmValue: number | null = null;
  const { easySpm, testSpm } = baseline;
  if (beginner) {
    if (easySpm != null) spmValue = effort === 'easy' ? easySpm : easySpm * 1.04;
  } else if (testSpm != null) {
    if (easySpm != null && easySpm < testSpm) {
      const testShare = baseline.referenceSpeed / (baseline.referenceSpeed / (1 + 40 / 240));
      const f = clamp((zone.mid - 0.85) / (testShare - 0.85), 0, 1);
      spmValue = easySpm + (testSpm - easySpm) * f;
    } else {
      spmValue = testSpm * FALLBACK_SPM[effort];
    }
  } else if (easySpm != null) {
    spmValue = easySpm * (FALLBACK_SPM[effort] / FALLBACK_SPM.easy);
  }
  let spm: MetricRange | null = null;
  if (spmValue != null) {
    const mid = spmValue + (baseline.spmAdjustments?.[effort] ?? 0);
    spm = {
      lo: clamp(Math.round(mid - 4), 5, 200),
      hi: clamp(Math.round(mid + 4), 5, 200),
    };
  }

  return {
    pace: { lo: pace(zone.to), hi: pace(zone.from) },
    planPace: pace(zone.mid),
    power,
    spm,
  };
}

export function allBaselineTargets(
  baseline: Baseline
): Partial<Record<TrainingEffort, EffortTargets>> {
  const out: Partial<Record<TrainingEffort, EffortTargets>> = {};
  for (const effort of TRAINING_EFFORTS) {
    const targets = baselineTargets(baseline, effort);
    if (targets) out[effort] = targets;
  }
  return out;
}

/** Heart-rate guidance as text. Null means use perceived effort. */
export function heartRateGuidance(
  effort: TrainingEffort,
  maxHr: number | null,
  seconds?: number | null
): string | null {
  if (seconds != null && seconds <= 30) return null;
  if (maxHr == null || !Number.isFinite(maxHr) || maxHr <= 0) return null;
  switch (effort) {
    case 'easy':
      return `Up to ${Math.ceil(maxHr * 0.7) - 1} bpm`;
    case 'steady':
      return `${Math.ceil(maxHr * 0.7)}–${Math.ceil(maxHr * 0.8) - 1} bpm`;
    case 'threshold':
      return `${Math.ceil(maxHr * 0.8)}–${Math.ceil(maxHr * 0.9) - 1} bpm`;
    case 'hard':
      return `${Math.ceil(maxHr * 0.9)} bpm and above (informational)`;
  }
}

export function nextRetestAt(baseline: Pick<Baseline, 'testedAt'>): number {
  return baseline.testedAt + BASELINE_RETEST_DAYS * BASELINE_DAY_MS;
}

export interface TrainingSegment extends BaselineMeasurement {
  effort: TrainingEffort;
  /** Planned pace when the workout was done. */
  targetPace: number | null;
}

/** Measurements of each prescribed effort in a personalized plan workout. */
export function analyzeTraining(source: BaselineSource): TrainingSegment[] {
  const coaching = source.workout.coaching;
  if (!coaching || coaching.test || !coaching.efforts) return [];
  const planned = source.workout.blocks.flatMap((block) =>
    Array.from({ length: block.repeat }, () =>
      block.steps.map((step, i) => ({ block, step, i }))
    ).flat()
  );
  const efforts: (TrainingEffort | 'rest')[] = [];
  let offset = 0;
  for (const block of source.workout.blocks) {
    const own = coaching.efforts.slice(offset, offset + block.steps.length);
    offset += block.steps.length;
    for (let r = 0; r < block.repeat; r++) efforts.push(...own);
  }

  const groups = new Map<TrainingEffort, TrainingSegment[]>();
  let start = 0;
  source.steps.forEach((step, index) => {
    const end = start + step.seconds;
    const effort = efforts[index];
    const plan = planned[index]?.step;
    if (plan && plan.kind === 'paddle' && effort && effort !== 'rest' && step.seconds >= 60) {
      const m = measureWindow(source, index, start, end, 'after-minute');
      const list = groups.get(effort) ?? [];
      list.push({
        ...m,
        effort,
        targetPace: plan.target?.type === 'pace' ? plan.target.secondsPer500m : null,
      });
      groups.set(effort, list);
    }
    start = end;
  });

  const out: TrainingSegment[] = [];
  for (const [effort, list] of groups) {
    const usable = list.filter((s) => s.speed != null && s.distanceCoverage >= 0.8);
    if (!usable.length) continue;
    const weighted = (items: TrainingSegment[], value: (s: TrainingSegment) => number | null) => {
      let sum = 0;
      let time = 0;
      for (const item of items) {
        const v = value(item);
        if (v != null) {
          sum += v * item.seconds;
          time += item.seconds;
        }
      }
      return time > 0 ? sum / time : null;
    };
    const seconds = usable.reduce((n, s) => n + s.seconds, 0);
    const distance = usable.reduce((n, s) => n + s.distanceMeters, 0);
    out.push({
      effort,
      seconds: Math.round(seconds),
      distanceMeters: Math.round(distance),
      speed: seconds > 0 ? Math.round((distance / seconds) * 10000) / 10000 : null,
      powerWatts: weighted(usable, (s) => s.powerWatts),
      spm: weighted(usable, (s) => s.spm),
      heartRateBpm: weighted(usable, (s) => s.heartRateBpm),
      resistanceLevel: weighted(usable, (s) => s.resistanceLevel),
      completed: list.every((s) => s.completed),
      paused: list.some((s) => s.paused),
      distanceCoverage: weighted(usable, (s) => s.distanceCoverage) ?? 0,
      targetPace: weighted(usable, (s) => s.targetPace),
    });
  }
  return out;
}
