import { PACE_BAND_MID, type AiEffort } from '@paddleerg/shared';
import type { PlanState } from '@/src/account/plan';
import { profileBaseline, type AthleteProfileInput } from '@/src/metrics/bandDefaults';
import type { TargetConfig, TargetMetricId } from '@/src/metrics/bands';
import { paceBands } from '@/src/metrics/trainingBands';
import type { StravaSportType } from '@/src/strava/config';

type Effort = Exclude<AiEffort, 'rest'>;
type Range = Pick<TargetConfig, 'lo' | 'hi' | 'nearMargin'>;

export interface CoachingTargets {
  source: 'plan' | 'goal';
  goal: string;
  session: {
    number: number;
    count: number;
    name: string;
    effort: Effort;
  } | null;
  /** The saved goal changed after the current plan was accepted. */
  planGoalChanged: boolean;
  /** Targets come from a baseline test, or wait for one. */
  personalized?: boolean;
  baselineTest?: boolean;
  effort?: Effort | null;
  targets: Record<TargetMetricId, Range>;
}

export interface CoachingTargetInput {
  goal: string | null;
  plan: PlanState | null;
  sport: StravaSportType;
  profile: AthleteProfileInput;
  threshold?: number | null;
}

const EFFORTS: Effort[] = ['easy', 'steady', 'threshold', 'hard'];
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const valid = (n: number | null | undefined, min: number, max: number): n is number =>
  n != null && Number.isFinite(n) && n >= min && n <= max;
const normalize = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

function around(mid: number, half: number, near: number, min = 1, max = 2000): Range {
  return {
    lo: clamp(Math.round(mid - half), min, max),
    hi: clamp(Math.round(mid + half), min, max),
    nearMargin: Math.max(1, Math.round(near)),
  };
}

function bandRange(effort: Effort, threshold: number): Range {
  const band = paceBands(threshold)[EFFORTS.indexOf(effort)];
  return {
    lo: clamp(band.fast, 60, 900),
    hi: clamp(band.slow, 60, 900),
    nearMargin: 10,
  };
}

function effortForPace(pace: number, threshold: number): Effort {
  const share = threshold / pace;
  if (share < 0.9) return 'easy';
  if (share < 0.96) return 'steady';
  if (share < 1.02) return 'threshold';
  return 'hard';
}

function strokeFactor(share: number): number {
  return clamp(1 + (share - PACE_BAND_MID.steady) * 1.25, 0.75, 1.4);
}

function powerFactor(share: number): number {
  return clamp((share / PACE_BAND_MID.steady) ** 3, 0.2, 4);
}

function clock(text: string): number | null {
  const parts = text.split(':').map(Number);
  if (parts.some((p) => !Number.isFinite(p))) return null;
  return parts.reduce((sum, p) => sum * 60 + p, 0);
}

interface GoalNumbers {
  pace: number | null;
  spm: number | null;
  power: number | null;
}

/** Numeric targets the athlete wrote into a free-form goal. */
export function goalNumbers(goal: string): GoalNumbers {
  const text = goal.toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1');
  let pace: number | null = null;

  const direct = text.match(
    /\b(\d{1,2}:[0-5]\d)\s*(?:\/|per\s+)\s*500(?:\s*(?:m|meters?|metres?))?\b/
  );
  if (direct) pace = clock(direct[1]);

  if (pace == null) {
    const distance = text.match(
      /\b(\d+(?:\.\d+)?)\s*(km|k|kilometers?|kilometres?|m|meters?|metres?)\b[^.;!?\n]{0,30}?\b(?:in|under|within|below|less than)\s+(?:about\s+)?(?:(\d{1,2}:[0-5]\d(?::[0-5]\d)?)|(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b(?:\s*(?:and\s*)?(\d+(?:\.\d+)?)\s*(?:seconds?|secs?|s)\b)?)/
    );
    if (distance) {
      const meters = Number(distance[1]) * (distance[2].startsWith('k') ? 1000 : 1);
      let seconds = 0;
      if (distance[3]) seconds = clock(distance[3]) ?? 0;
      else {
        const amount = Number(distance[4]);
        const unit = distance[5];
        seconds = unit.startsWith('h')
          ? amount * 3600
          : unit.startsWith('s')
            ? amount
            : amount * 60;
        if (distance[6]) seconds += Number(distance[6]);
      }
      if (meters > 0 && seconds > 0) pace = (seconds / meters) * 500;
    }
  }

  const spm = text.match(/\b(\d+(?:\.\d+)?)\s*(?:spm\b|strokes?\s*(?:\/|per\s+)\s*(?:min(?:ute)?s?\b))/);
  const power = text.match(/\b(\d+(?:\.\d+)?)\s*(?:w|watts?)\b/);
  const spmValue = spm ? Number(spm[1]) : null;
  const powerValue = power ? Number(power[1]) : null;
  return {
    pace: valid(pace, 60, 900) ? pace : null,
    spm: valid(spmValue, 5, 200) ? spmValue : null,
    power: valid(powerValue, 1, 2000) ? powerValue : null,
  };
}

/** Training effort suggested by a goal that has no active plan yet. */
export function goalEffort(goal: string): Effort {
  const text = goal.toLowerCase();
  if (/\b(recover(?:y|ing)?|easy|easier|gentle|relax(?:ed|ing)?|low[- ]intensity|rehab(?:ilitation)?|injur(?:y|ed))\b/.test(text)) {
    return 'easy';
  }
  if (/\b(sprints?|sprinting|explosive|all[- ]out)\b/.test(text) || /\b(?:100|200|250|500)\s*(?:m|meters?|metres?)\b/.test(text)) {
    return 'hard';
  }
  if (/\b(race|races|racing|fast|faster|speed|threshold|intervals?)\b/.test(text) || /\b(?:(?:1000|2000)\s*(?:m|meters?|metres?)|[12]\s*(?:k|km))\b/.test(text)) {
    return 'threshold';
  }
  if (/\b(endurance|long|longer|base|marathon|habit|consistent(?:ly)?)\b/.test(text) || /\b(?:[3-9]|\d{2,})\s*(?:k|km)\b/.test(text)) {
    return 'easy';
  }
  return 'steady';
}

/** Targets for the next accepted plan session, or for the saved goal before a plan applies. */
export function deriveCoachingTargets(input: CoachingTargetInput): CoachingTargets | null {
  const savedGoal = normalize(input.goal);
  const plan = input.plan?.accepted ? input.plan : null;
  const next = plan?.sessions[plan.nextIndex] ?? null;
  const planGoal = normalize(plan?.goal);
  const changed = Boolean(plan && savedGoal && savedGoal !== planGoal);
  const goal = savedGoal || planGoal;
  if (!goal) return null;

  const base = profileBaseline(input.sport, input.profile);
  const usePlan = Boolean(plan && next && !changed);
  const threshold = valid(input.threshold, 60, 900)
    ? input.threshold
    : usePlan && valid(plan?.thresholdPaceSecondsPer500m, 60, 900)
      ? plan!.thresholdPaceSecondsPer500m!
      : base.paceSec * PACE_BAND_MID.steady;

  const build = (
    mainPace: Range,
    avgPace: Range,
    mainShare: number,
    avgPowerFactor: number,
    numbers?: GoalNumbers
  ): Record<TargetMetricId, Range> => {
    const spm = numbers?.spm ?? base.spm * strokeFactor(mainShare);
    const power = numbers?.power ?? base.power * powerFactor(mainShare);
    const avgPower =
      numbers?.power != null
        ? numbers.power
        : base.power * avgPowerFactor;
    return {
      spm: around(spm, 4, 4, 5, 200),
      pace: mainPace,
      avgPace,
      power: around(power, power * 0.12, power * 0.13),
      avgPower: around(avgPower, avgPower * 0.12, avgPower * 0.13),
    };
  };

  if (usePlan && plan && next) {
    const steps: {
      effort: Effort;
      seconds: number;
      meters: number;
      share: number;
    }[] = [];
    for (const block of next.draft?.blocks ?? []) {
      for (const step of block.steps) {
        if (step.effort === 'rest' || !EFFORTS.includes(step.effort)) continue;
        const share = PACE_BAND_MID[step.effort];
        const pace = clamp(Math.round(threshold / share), 60, 900);
        const seconds =
          step.endsBy === 'distance' ? (step.amount / 500) * pace : step.amount;
        const total = seconds * block.repeat;
        if (total > 0) {
          steps.push({ effort: step.effort, seconds: total, meters: (total / pace) * 500, share });
        }
      }
    }

    if (steps.length > 0) {
      const main = steps.reduce((hardest, step) =>
        EFFORTS.indexOf(step.effort) > EFFORTS.indexOf(hardest.effort) ? step : hardest
      );
      const seconds = steps.reduce((sum, s) => sum + s.seconds, 0);
      const meters = steps.reduce((sum, s) => sum + s.meters, 0);
      const averagePace = (seconds / meters) * 500;
      const averagePower =
        steps.reduce((sum, s) => sum + s.seconds * powerFactor(s.share), 0) / seconds;
      const mainRange = bandRange(main.effort, threshold);
      const uniform = steps.every((s) => s.effort === main.effort);
      return {
        source: 'plan',
        goal,
        session: {
          number: plan.nextIndex + 1,
          count: plan.sessions.length,
          name: next.name,
          effort: main.effort,
        },
        planGoalChanged: false,
        targets: build(
          mainRange,
          uniform ? { ...mainRange } : around(averagePace, 5, 10, 60, 900),
          main.share,
          averagePower
        ),
      };
    }
  }

  const numbers = goalNumbers(goal);
  const effort = numbers.pace != null ? effortForPace(numbers.pace, threshold) : goalEffort(goal);
  const share = numbers.pace != null ? threshold / numbers.pace : PACE_BAND_MID[effort];
  const pace =
    numbers.pace != null ? around(numbers.pace, 3, 10, 60, 900) : bandRange(effort, threshold);
  return {
    source: 'goal',
    goal,
    session: null,
    planGoalChanged: Boolean(changed && next),
    targets: build(pace, { ...pace }, share, powerFactor(share), numbers),
  };
}
