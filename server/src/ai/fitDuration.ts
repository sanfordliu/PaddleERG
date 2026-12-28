import {
  convertAiDraft,
  workoutTotals,
  type AiWorkoutDraft,
  type StructuredWorkout,
} from '@paddleerg/shared';

type Entry = {
  block: number;
  step: number;
  repeat: number;
};

function totalOf(draft: AiWorkoutDraft): number {
  return draft.blocks.reduce(
    (sum, block) => sum + block.repeat * block.steps.reduce((inner, step) => inner + step.amount, 0),
    0
  );
}

/** The app skips rest at the end of a workout, so it does not count toward the duration. */
function removeTrailingRest(draft: AiWorkoutDraft): void {
  while (draft.blocks.length) {
    const last = draft.blocks[draft.blocks.length - 1];
    const step = last.steps[last.steps.length - 1];
    if (!step) {
      draft.blocks.pop();
      continue;
    }
    if (step.effort !== 'rest') return;
    if (last.repeat > 1) {
      last.repeat -= 1;
      draft.blocks.push({ repeat: 1, steps: last.steps.map((item) => ({ ...item })) });
      continue;
    }
    last.steps.pop();
  }
}

/**
 * Distributes a small time difference across existing steps in proportion to their length.
 * Proportional changes preserve the relationship between work and recovery.
 */
function adjust(draft: AiWorkoutDraft, entries: Entry[], delta: number): boolean {
  const steps = entries.map((entry) => draft.blocks[entry.block].steps[entry.step]);
  const total = entries.reduce((sum, entry, i) => sum + steps[i].amount * entry.repeat, 0);
  if (total <= 0) return false;
  const original = steps.map((step) => step.amount);
  steps.forEach((step) => {
    step.amount = Math.max(1, Math.round(step.amount * ((total + delta) / total)));
  });
  let remainder = total + delta - entries.reduce((sum, entry, i) => sum + steps[i].amount * entry.repeat, 0);

  // Correct rounding, preferring a step that occurs once.
  const order = entries
    .map((entry, i) => ({ entry, i }))
    .sort((a, b) => a.entry.repeat - b.entry.repeat || steps[b.i].amount - steps[a.i].amount);
  for (const { entry, i } of order) {
    if (remainder === 0) break;
    const change = Math.trunc(remainder / entry.repeat);
    if (change !== 0 && steps[i].amount + change >= 1) {
      steps[i].amount += change;
      remainder -= change * entry.repeat;
    }
  }
  if (remainder === 0) return true;

  // A workout made entirely of repeated steps may need one occurrence separated.
  const index = entries.findIndex((entry) => entry.repeat > 1);
  if (index >= 0) {
    const entry = entries[index];
    const block = draft.blocks[entry.block];
    const step = block.steps[entry.step];
    if (step.amount + remainder >= 1) {
      block.repeat -= 1;
      const single = { repeat: 1, steps: block.steps.map((item) => ({ ...item })) };
      single.steps[entry.step].amount += remainder;
      draft.blocks.splice(entry.block + 1, 0, single);
      return true;
    }
  }
  steps.forEach((step, i) => {
    step.amount = original[i];
  });
  return false;
}

/**
 * Corrects small differences so a workout uses the athlete's available time.
 * Larger differences return to the coach, who can redesign the main set for its purpose.
 */
export function fitDraftToTime(
  draft: AiWorkoutDraft,
  workout: StructuredWorkout,
  target: number
): AiWorkoutDraft | null {
  const originalTotal = workoutTotals(workout).seconds;
  if (originalTotal === target) return draft;

  const fitted: AiWorkoutDraft = {
    ...draft,
    blocks: draft.blocks.map((block, b) => ({
      repeat: block.repeat,
      steps: block.steps.map((step, s) => {
        if (step.endsBy === 'time') return { ...step };
        const targetPace = workout.blocks[b]?.steps[s]?.target;
        const pace = targetPace?.type === 'pace' ? targetPace.secondsPer500m : null;
        return {
          effort: step.effort,
          endsBy: 'time' as const,
          amount: pace ? Math.max(1, Math.round((step.amount / 500) * pace)) : 0,
        };
      }),
    })),
  };
  if (fitted.blocks.some((block) => block.steps.some((step) => step.amount < 1))) return null;
  removeTrailingRest(fitted);

  const entries: Entry[] = [];
  fitted.blocks.forEach((block, b) =>
    block.steps.forEach((_, s) => entries.push({ block: b, step: s, repeat: block.repeat }))
  );
  if (!entries.length) return null;
  const delta = target - totalOf(fitted);
  if (delta === 0) return fitted;

  const tolerance = Math.min(Math.max(60, target * 0.1), 180, target * 0.2);
  if (Math.abs(delta) > tolerance) return null;

  const first = entries[0];
  const last = entries[entries.length - 1];
  const hasEdges = entries.length > 2 && first.repeat === 1 && last.repeat === 1;
  const main = hasEdges ? entries.slice(1, -1) : entries;
  const sum = (list: Entry[]) =>
    list.reduce(
      (total, entry) => total + fitted.blocks[entry.block].steps[entry.step].amount * entry.repeat,
      0
    );

  // Prefer the main set, keeping the warm-up and cool-down as the coach wrote them.
  // If that would change a short main set too much, share the change across the workout.
  const candidates = main === entries ? [entries] : [main, entries];
  for (const candidate of candidates) {
    const length = sum(candidate);
    if (Math.abs(delta) > length * 0.25 && candidate !== entries) continue;
    const copy: AiWorkoutDraft = {
      ...fitted,
      blocks: fitted.blocks.map((block) => ({
        repeat: block.repeat,
        steps: block.steps.map((step) => ({ ...step })),
      })),
    };
    if (adjust(copy, candidate, delta)) return copy;
  }
  return null;
}

export function fitWorkoutToTime(
  draft: AiWorkoutDraft,
  workout: StructuredWorkout,
  target: number,
  threshold: number | null
) {
  const fitted = fitDraftToTime(draft, workout, target);
  if (!fitted) return null;
  const converted = convertAiDraft(fitted, {
    id: workout.id,
    thresholdPaceSecondsPer500m: threshold,
  });
  if (!converted.ok || workoutTotals(converted.workout).seconds !== target) return null;
  return converted;
}
