import { AI_EFFORTS, AI_WORKOUT_LIMITS, type AiDraftBlock, type AiDraftStep, type AiEffort, type AiWorkoutDraft } from '@paddleerg/shared';
import { AccountError } from '../account/errors';
import { decode, record } from './coaching';

function fail(message: string): never {
  throw new AccountError(400, 'invalid_request', message);
}

function num(value: unknown): number {
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return typeof value === 'number' ? value : NaN;
}

function time(value: unknown, path: string): number {
  const n = num(value);
  if (!Number.isFinite(n) || Math.round(n * 60) < 1) {
    fail(`${path} must be a positive number of minutes.`);
  }
  return Math.round(n * 60);
}

function edge(value: unknown, path: string): AiDraftStep[] {
  if (value == null || value === 0) return [];
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      const step = record(item);
      return makeStep(step.effort ?? 'easy', time(step.minutes, `${path}[${index}].minutes`), path);
    });
  }
  if (typeof value === 'object') {
    const step = record(value);
    return [makeStep(step.effort ?? 'easy', time(step.minutes, `${path}.minutes`), path)];
  }
  return [makeStep('easy', time(value, path), path)];
}

function makeStep(effort: unknown, amount: number, path: string): AiDraftStep {
  const normalized = typeof effort === 'string' ? effort.trim().toLowerCase() : effort;
  if (typeof normalized !== 'string' || !(AI_EFFORTS as readonly string[]).includes(normalized)) {
    fail(`${path}: effort must be one of ${AI_EFFORTS.join(', ')}.`);
  }
  return { effort: normalized as AiEffort, endsBy: 'time', amount };
}

const duration = (steps: AiDraftStep[]) => steps.reduce((sum, step) => sum + step.amount, 0);

/** Scales a sequence to an exact duration, preferring durations that are easy to follow. */
function scale(steps: AiDraftStep[], target: number): AiDraftStep[] {
  const total = duration(steps);
  const result = steps.map((step) => {
    const exact = (step.amount * target) / total;
    const unit = exact >= 180 ? 60 : exact >= 60 ? 30 : exact >= 15 ? 5 : 1;
    return { ...step, amount: Math.max(1, Math.round(exact / unit) * unit) };
  });
  let longest = 0;
  result.forEach((step, index) => {
    if (step.amount > result[longest].amount) longest = index;
  });
  const remainder = target - duration(result);
  if (result[longest].amount + remainder >= 1) {
    result[longest].amount += remainder;
    return result;
  }
  const exact = steps.map((step) => ({ ...step, amount: Math.max(1, Math.round((step.amount * target) / total)) }));
  exact[longest].amount += target - duration(exact);
  return exact;
}

/** Fits a continuous main set, preserving brief demanding efforts within a longer aerobic session. */
function fitContinuous(main: AiDraftStep[], target: number): AiDraftStep[] {
  const brief = main.map((step, index) => {
    if ((step.effort === 'hard' || step.effort === 'threshold') && step.amount <= 180) return true;
    if (step.effort !== 'easy' && step.effort !== 'rest') return false;
    const previous = main[index - 1];
    return Boolean(
      previous &&
        (previous.effort === 'hard' || previous.effort === 'threshold') &&
        previous.amount <= 180 &&
        step.amount <= 180
    );
  });
  const hasBriefEffort = main.some(
    (step) => (step.effort === 'hard' || step.effort === 'threshold') && step.amount <= 180
  );
  // Small values can express relative proportions of a progressive session.
  const actualDurations = duration(main) >= target * 0.6 && duration(main) <= target * 1.6;
  if (!actualDurations) return scale(main, target);
  const aerobic = main.filter((_, index) => !brief[index]);
  if (
    hasBriefEffort &&
    aerobic.length > 0 &&
    aerobic.every((step) => step.effort === 'easy' || step.effort === 'steady')
  ) {
    const fixed = duration(main.filter((_, index) => brief[index]));
    const remaining = target - fixed;
    if (remaining >= Math.max(aerobic.length, duration(aerobic) * 0.5)) {
      const fitted = scale(aerobic, remaining);
      let index = 0;
      return main.map((step, i) => (brief[i] ? { ...step } : fitted[index++]));
    }
  }
  return scale(main, target);
}

/** Fits repeated rounds to a duration while keeping every round the same. */
function fitRounds(
  round: AiDraftStep[],
  count: number,
  omitLast: boolean,
  target: number
): { steps: AiDraftStep[]; remainder: number } | null {
  const total = duration(round) * count - (omitLast ? round[round.length - 1].amount : 0);
  const steps = round.map((step) => {
    const exact = (step.amount * target) / total;
    const unit = exact >= 120 ? 30 : exact >= 30 ? 15 : exact >= 10 ? 5 : 1;
    return { ...step, amount: Math.max(1, Math.floor(exact / unit) * unit) };
  });
  const used = () => duration(steps) * count - (omitLast ? steps[steps.length - 1].amount : 0);
  let remainder = target - used();
  const idx = Math.max(0, steps.findIndex((step) => step.effort !== 'easy' && step.effort !== 'rest'));
  if (remainder < 0) return null;
  // Distribute most of the remaining time evenly across the work intervals.
  const unit = steps[idx].amount >= 120 ? 30 : steps[idx].amount >= 30 ? 15 : 5;
  const increase = Math.floor(remainder / count / unit) * unit;
  steps[idx].amount += increase;
  remainder -= increase * count;
  return { steps, remainder };
}

/** Collapses a main set when the coach wrote several identical rounds as one sequence. */
function singleRound(main: AiDraftStep[]): AiDraftStep[] {
  for (let size = 1; size <= main.length / 2; size++) {
    if (main.length % size !== 0) continue;
    if (main.every((step, index) => {
      const base = main[index % size];
      return step.effort === base.effort && step.amount === base.amount;
    })) return main.slice(0, size);
  }
  return main;
}

export const structuredWorkoutSchema = {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      maxLength: 60,
      description: 'A short name of two to five words that tells the athlete the purpose and intensity, such as "Easy technique: catch and finish" or "Threshold endurance intervals". Use words only, without durations or repetition counts.',
    },
    warmup: {
      type: 'number',
      description: 'Minutes of easy warm-up paddling.',
    },
    pattern: {
      type: 'string',
      enum: ['continuous', 'intervals'],
      description:
        'continuous: perform the main sequence once; the app scales its steps to fill the main set. intervals: the main sequence is one round of work and recovery; the app repeats that round to fill the main set.',
    },
    main: {
      type: 'array',
      minItems: 1,
      maxItems: 10,
      description:
        'The main set. For a continuous workout, list its steps in order; minutes are relative proportions, and a single step needs only an effort. For intervals, list one round, including its recovery, with the desired duration of each step.',
      items: {
        type: 'object',
        properties: {
          effort: { type: 'string', enum: [...AI_EFFORTS] },
          minutes: {
            type: 'number',
            description: 'Duration in minutes. Fractions are allowed, such as 0.25 for 15 seconds.',
          },
        },
        required: ['effort'],
        additionalProperties: false,
      },
    },
    rounds: {
      type: 'integer',
      minimum: 1,
      maximum: 20,
      description:
        'For intervals, the number of rounds you prescribe for this workout, chosen to suit its purpose and the athlete’s available time. The app performs this many rounds and fills any remaining main-set time with support. For a continuous workout, use 1.',
    },
    support: {
      type: 'string',
      enum: ['easy', 'steady'],
      description:
        'Used with rounds: the aerobic paddling that follows the limited interval set, either easy recovery or steady endurance.',
    },
    cooldown: {
      type: 'number',
      description: 'Minutes of easy cool-down paddling.',
    },
    why: {
      type: 'string',
      description:
        'One concise sentence explaining what the main set develops, why its intensity and recovery suit that purpose, and a specific technique or pacing cue. Describe the purpose without listing durations or repetition counts.',
    },
  },
  required: ['title', 'warmup', 'pattern', 'main', 'rounds', 'support', 'cooldown', 'why'],
  additionalProperties: false,
};

/**
 * Builds a workout around the main set chosen by the coach.
 * The app allocates the time between the warm-up and cool-down to that main set.
 */
export function buildStructuredWorkout(input: unknown, availableSeconds: number): AiWorkoutDraft {
  const raw = record(input);
  const warmup = edge(decode(raw.warmup), 'warmup');
  const cooldown = edge(decode(raw.cooldown), 'cooldown');
  const mainTime = availableSeconds - duration(warmup) - duration(cooldown);
  if (mainTime < availableSeconds * 0.4) {
    fail(
      `The warm-up and cool-down leave ${Math.max(0, mainTime) / 60} minutes for the main set of a ${availableSeconds / 60}-minute workout. The main set should take most of the workout.`
    );
  }
  const mainRaw = decode(raw.main);
  if (!Array.isArray(mainRaw) || mainRaw.length === 0 || mainRaw.length > 20) {
    fail('main must be a JSON array containing the steps of the main set.');
  }
  const pattern = raw.pattern;
  if (pattern != null && pattern !== 'continuous' && pattern !== 'intervals') {
    fail('pattern must be continuous or intervals.');
  }

  const main: AiDraftStep[] = [];
  for (const [index, value] of mainRaw.entries()) {
    const step = record(value);
    if ('target' in step || 'pace' in step || 'secondsPer500m' in step) {
      fail(`main[${index}]: the app sets paces. Provide only the effort and duration.`);
    }
    const amount =
      step.minutes == null && pattern !== 'intervals'
        ? 60
        : time(step.minutes, `main[${index}].minutes`);
    const repeat = step.repeat == null ? 1 : num(step.repeat);
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) {
      fail(`main[${index}].repeat must be a whole number from 1 to 20.`);
    }
    for (let r = 0; r < repeat; r++) {
      main.push(makeStep(step.effort, amount, `main[${index}]`));
      const recovery = step.recoveryMinutes;
      if (recovery != null && num(recovery) !== 0) {
        main.push(makeStep(step.recoveryEffort ?? 'easy', time(recovery, `main[${index}].recoveryMinutes`), `main[${index}]`));
      }
    }
  }
  if (!main.some((step) => step.effort !== 'rest')) fail('The main set needs paddling.');

  const blocks: AiDraftBlock[] = [];
  const add = (repeat: number, steps: AiDraftStep[]) => {
    if (!steps.length) return;
    while (repeat > 0) {
      const part = Math.min(repeat, AI_WORKOUT_LIMITS.repeat);
      const last = blocks[blocks.length - 1];
      if (
        part === 1 &&
        last?.repeat === 1 &&
        last.steps.length + steps.length <= AI_WORKOUT_LIMITS.stepsPerBlock
      ) {
        for (const step of steps) {
          const previous = last.steps[last.steps.length - 1];
          if (previous && previous.effort === step.effort && previous.endsBy === 'time') {
            previous.amount += step.amount;
          } else {
            last.steps.push({ ...step });
          }
        }
      } else {
        blocks.push({ repeat: part, steps: steps.map((step) => ({ ...step })) });
      }
      repeat -= part;
    }
  };

  const intervals =
    pattern === 'intervals' ||
    (pattern == null &&
      main.length > 1 &&
      ['easy', 'rest'].includes(main[main.length - 1].effort) &&
      main.some((step) => step.effort !== 'easy' && step.effort !== 'rest'));

  const sameAerobicEffort =
    (main[0].effort === 'easy' || main[0].effort === 'steady') &&
    main.every((step) => step.effort === main[0].effort);
  if (!intervals || sameAerobicEffort) {
    add(1, warmup);
    add(1, fitContinuous(main, mainTime));
  } else {
    const round = singleRound(main);
    const cycle = duration(round);
    const last = round[round.length - 1];
    const endsWithRecovery =
      round.length > 1 && (last.effort === 'easy' || last.effort === 'rest');

    let requested: number | undefined;
    if (raw.rounds != null) {
      requested = num(raw.rounds);
      if (!Number.isInteger(requested) || requested < 1 || requested > 60) {
        fail('rounds must be a whole number from 1 to 20.');
      }
    }

    let count = 0;
    let omitLast = false;
    let used = 0;
    const limit = Math.min(60, requested ?? 60);
    for (let n = 1; n <= limit; n++) {
      for (const omit of endsWithRecovery ? [false, true] : [false]) {
        const total = cycle * n - (omit ? last.amount : 0);
        if (total > mainTime) continue;
        // Prefer more rounds, and prefer moving directly into the cool-down when time is equal.
        if (n > count || (n === count && total > used)) {
          count = n;
          omitLast = omit;
          used = total;
        }
      }
    }

    let chosen = round.map((step) => ({ ...step }));
    let support: AiDraftStep[] = [];
    // Preserve the number of rounds the coach prescribed when a modest adjustment makes them fit.
    if (requested != null && requested > count && requested * round.length <= 400) {
      const needed = cycle * requested - (endsWithRecovery ? last.amount : 0);
      const deficit = needed - mainTime;
      const edges = [...warmup, ...cooldown].filter((step) => step.effort === 'easy');
      const capacity = edges.map((step) => Math.floor(step.amount / 3));
      if (deficit > 0 && deficit <= capacity.reduce((sum, value) => sum + value, 0)) {
        let left = deficit;
        // Take time from both ends, preferring durations that are easy to follow.
        for (const unit of [30, 1]) {
          while (left >= unit && capacity.some((value) => value >= unit)) {
            for (let i = 0; i < edges.length && left >= unit; i++) {
              if (capacity[i] < unit) continue;
              const take = unit === 1 ? Math.min(left, capacity[i]) : unit;
              edges[i].amount -= take;
              capacity[i] -= take;
              left -= take;
            }
          }
        }
        count = requested;
        omitLast = endsWithRecovery;
        used = mainTime;
      } else if (deficit > 0 && mainTime / needed >= 0.7) {
        const fitted = fitRounds(round, requested, endsWithRecovery, mainTime);
        if (fitted) {
          count = requested;
          omitLast = endsWithRecovery;
          chosen = fitted.steps;
          used = mainTime - fitted.remainder;
        }
      }
    }
    if (count === 0) {
      if (cycle > mainTime * 1.6) {
        fail(
          `One round of this main set lasts ${cycle / 60} minutes, while the main set has ${mainTime / 60} minutes. Choose interval lengths suited to the available time.`
        );
      }
      count = 1;
      chosen = scale(round, mainTime);
      used = mainTime;
    }
    if (count * round.length > 400) fail('The main set contains too many intervals. Use longer intervals.');

    let remainder = mainTime - used;
    // When a large gap remains, one additional round can use the time better if
    // shortening each round only slightly changes the coach's intended effort.
    if (
      requested == null &&
      count < 60 &&
      (count + 1) * round.length <= 400 &&
      remainder > Math.max(180, availableSeconds * 0.15) &&
      round.some((step) => step.effort !== 'easy' && step.effort !== 'rest')
    ) {
      const next = count + 1;
      const needed = cycle * next - (endsWithRecovery ? last.amount : 0);
      if (needed > mainTime && mainTime / needed >= 0.75) {
        const fitted = fitRounds(round, next, endsWithRecovery, mainTime);
        if (fitted) {
          count = next;
          omitLast = endsWithRecovery;
          chosen = fitted.steps;
          remainder = fitted.remainder;
        }
      }
    }
    if (remainder > 0 && requested != null) {
      const effort = raw.support === 'steady' ? 'steady' : 'easy';
      if (remainder >= 60) {
        // Keep the recovery after the final round when another training segment follows.
        if (omitLast) {
          if (last.amount < remainder) {
            omitLast = false;
            remainder -= last.amount;
          }
        }
        support = [makeStep(effort, remainder, 'support')];
        remainder = 0;
      }
    }

    if (remainder > 0) {
      // Extend longer work intervals slightly when every round can gain the same friendly amount.
      const work = chosen.findIndex((step) => step.effort === 'threshold' || step.effort === 'steady' || step.effort === 'hard');
      if (work >= 0 && requested == null) {
        const step = chosen[work];
        const unit = step.amount >= 120 ? 30 : 15;
        const maxIncrease = step.effort === 'hard' && step.amount <= 60 ? 0 : step.amount * 0.25;
        const increase = Math.min(
          Math.floor(remainder / count / unit) * unit,
          Math.floor(maxIncrease / unit) * unit
        );
        if (increase > 0) {
          step.amount += increase;
          remainder -= increase * count;
        }
      }
    }

    if (remainder > 0) {
      // A long interval round can leave a large gap. Scale such a round rather than
      // turning a large part of the session into warm-up or cool-down.
      if (remainder > Math.max(180, availableSeconds * 0.15)) {
        const expanded: AiDraftStep[] = [];
        for (let i = 0; i < count; i++) expanded.push(...chosen.map((step) => ({ ...step })));
        if (omitLast) expanded.pop();
        const scaled = scale(expanded, duration(expanded) + remainder);
        // Use equal rounds whenever the scaled result can be represented uniformly.
        const uniform = chosen.map((step) => ({ ...step }));
        const total = duration(expanded);
        uniform.forEach((step) => {
          step.amount = Math.max(1, Math.round(step.amount * ((total + remainder) / total)));
        });
        let diff = total + remainder - (duration(uniform) * count - (omitLast ? uniform[uniform.length - 1].amount : 0));
        const idx = Math.max(0, uniform.findIndex((step) => step.effort !== 'easy' && step.effort !== 'rest'));
        const share = Math.trunc(diff / count);
        if (uniform[idx].amount + share >= 1) {
          uniform[idx].amount += share;
          diff -= share * count;
        }
        chosen = uniform;
        remainder = 0;
        if (diff > 0) {
          remainder = diff;
        } else if (diff < 0) {
          // Revert to a scaled sequence if rounding overshot.
          add(1, warmup);
          for (let i = 0; i < scaled.length; i += AI_WORKOUT_LIMITS.stepsPerBlock) {
            add(1, scaled.slice(i, i + AI_WORKOUT_LIMITS.stepsPerBlock));
          }
          add(1, cooldown);
          return finish(blocks, raw);
        }
      }
    }

    if (remainder > 0) {
      // Small remainders extend preparation and recovery, keeping the interval durations consistent.
      const warmShare = warmup.length ? Math.floor(remainder / 2 / 15) * 15 : 0;
      const coolShare = remainder - warmShare;
      if (warmShare > 0) warmup[warmup.length - 1].amount += warmShare;
      if (cooldown.length) cooldown[0].amount += coolShare;
      else cooldown.push(makeStep('easy', coolShare, 'cooldown'));
    }

    add(1, warmup);
    if (omitLast) {
      add(count - 1, chosen);
      add(1, chosen.slice(0, -1));
    } else {
      add(count, chosen);
    }
    add(1, support);
  }
  add(1, cooldown);
  return finish(blocks, raw);
}

function finish(blocks: AiDraftBlock[], raw: Record<string, unknown>): AiWorkoutDraft {
  let title = typeof raw.title === 'string' ? raw.title.trim() : '';
  // The app determines the final durations and number of rounds, so names describe the purpose.
  title = title
    .replace(/\s*[:–—-]\s*(?=[^:]*\d)[^:]*$/u, (part) =>
      /\d+\s*(?:x|×|min|sec|s\b|m\b)|(?:x|×)\s*\d+/i.test(part) ? '' : part
    )
    .trim();
  if (/\d+\s*[x×]\s*\d+|\d+\s*(?:min|minutes|sec|seconds)\b/i.test(title)) title = '';
  title = title.slice(0, 60);
  return {
    blocks,
    why: typeof raw.why === 'string' ? raw.why.trim().slice(0, AI_WORKOUT_LIMITS.whyLength) : '',
    ...(title ? { title } : {}),
  };
}
