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
 * Fits a coach's workout to the athlete's available time while keeping its sequence and efforts.
 * Small differences change easy and steady paddling; larger ones scale the whole workout.
 */
export function fitDraftToTime(
  draft: AiWorkoutDraft,
  workout: StructuredWorkout,
  target: number
): AiWorkoutDraft | null {
  const originalTotal = workoutTotals(workout).seconds;
  if (originalTotal === target) return draft;
  // A very different duration usually means the model used the wrong units.
  // Return it to the model instead of distorting the workout by scaling it.
  if (originalTotal != null && originalTotal - target > Math.max(target * 0.5, 5 * 60)) {
    return null;
  }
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
  const at = (entry: Entry) => fitted.blocks[entry.block].steps[entry.step];
  const total = totalOf(fitted);
  const delta = target - total;
  if (delta === 0) return fitted;

  const aerobic = entries.filter((entry) => ['easy', 'steady'].includes(at(entry).effort));
  const aerobicTotal = aerobic.reduce((sum, entry) => sum + at(entry).amount * entry.repeat, 0);
  const small = Math.abs(delta) <= Math.max(120, target * 0.25);
  // Preserve the coach's intervals when only a small amount of time differs.
  if (small) {
    const singles = aerobic
      .filter((entry) => entry.repeat === 1)
      .sort((a, b) => {
        const internal = (entry: Entry) => {
          const index = entries.indexOf(entry);
          return entries.length > 2 && index > 0 && index < entries.length - 1 ? 1 : 0;
        };
        return internal(b) - internal(a) || at(b).amount - at(a).amount;
      });
    if (delta > 0) {
      const first = singles[0];
      const index = first ? entries.indexOf(first) : -1;
      const internal = first && entries.length > 2 && index > 0 && index < entries.length - 1;
      if (first && (internal || delta <= 120)) {
        at(first).amount += delta;
        return fitted;
      }
      const last = fitted.blocks[fitted.blocks.length - 1];
      const extra = { effort: 'easy' as const, endsBy: 'time' as const, amount: delta };
      if (last.repeat === 1 && last.steps.length > 1 && last.steps[last.steps.length - 1].effort === 'easy') {
        const previous = last.steps[last.steps.length - 2];
        if (previous.effort === 'easy' && previous.endsBy === 'time') previous.amount += delta;
        else last.steps.splice(last.steps.length - 1, 0, extra);
      } else if (last.repeat === 1 && last.steps.length === 1 && last.steps[0].effort === 'easy' && fitted.blocks.length > 1) {
        const previous = fitted.blocks[fitted.blocks.length - 2];
        const previousStep = previous.steps[previous.steps.length - 1];
        if (previous.repeat === 1 && previousStep.effort === 'easy' && previousStep.endsBy === 'time') {
          previousStep.amount += delta;
        } else {
          fitted.blocks.splice(fitted.blocks.length - 1, 0, { repeat: 1, steps: [extra] });
        }
      } else {
        fitted.blocks.push({ repeat: 1, steps: [extra] });
      }
      return fitted;
    }
    let remaining = -delta;
    for (const entry of singles) {
      const step = at(entry);
      const minimum = Math.min(step.amount, Math.max(60, Math.ceil(step.amount / 2)));
      const reduction = Math.min(remaining, step.amount - minimum);
      step.amount -= reduction;
      remaining -= reduction;
      if (remaining === 0) return fitted;
    }
    // Distribute any remaining difference across the workout below.
  }
  // Fill a much shorter workout with aerobic paddling, preserving the coach's intervals.
  if (!small && delta > 0) {
    const effort = fitted.blocks.some((block) => block.steps.some((step) => step.effort !== 'easy' && step.effort !== 'rest'))
      ? ('steady' as const)
      : ('easy' as const);
    const last = fitted.blocks[fitted.blocks.length - 1];
    const extra = { effort, endsBy: 'time' as const, amount: delta };
    if (
      last.repeat === 1 &&
      last.steps[last.steps.length - 1].effort === 'easy' &&
      fitted.blocks.length > 0 &&
      (last.steps.length > 1 || fitted.blocks.length > 1)
    ) {
      if (last.steps.length < 20) {
        last.steps.splice(last.steps.length - 1, 0, extra);
      } else {
        fitted.blocks.splice(fitted.blocks.length - 1, 0, { repeat: 1, steps: [extra] });
      }
    } else {
      fitted.blocks.push({ repeat: 1, steps: [extra] });
    }
    return fitted;
  }
  const remainingDelta = target - totalOf(fitted);
  const useAerobic =
    small &&
    aerobic.length > 0 &&
    (delta > 0 || aerobicTotal + delta >= aerobicTotal * 0.4);
  const adjustable = useAerobic ? aerobic : entries;

  // Prefer the main part of the workout over its warm-up and cool-down when adding a little time.
  const weights = adjustable.map((entry) => {
    const index = entries.indexOf(entry);
    const edge = entries.length > 2 && (index === 0 || index === entries.length - 1);
    return at(entry).amount * (useAerobic && edge ? 0.5 : 1);
  });
  const weightedTotal = adjustable.reduce(
    (sum, entry, index) => sum + weights[index] * entry.repeat,
    0
  );
  adjustable.forEach((entry, index) => {
    const step = at(entry);
    const adjusted = step.amount + (remainingDelta * weights[index]) / weightedTotal;
    step.amount = Math.max(1, adjusted >= 60 ? Math.round(adjusted / 15) * 15 : Math.round(adjusted));
  });

  let remainder = target - totalOf(fitted);
  if (remainder !== 0) {
    // Correct rounding on a step that occurs once.
    let single = [...adjustable].reverse().find(
      (entry) => entry.repeat === 1 && at(entry).effort !== 'rest' && at(entry).amount + remainder >= 1
    );
    if (!single) {
      const index = fitted.blocks.findIndex((block) => block.repeat > 1);
      if (index >= 0) {
        const block = fitted.blocks[index];
        block.repeat -= 1;
        fitted.blocks.splice(index + 1, 0, {
          repeat: 1,
          steps: block.steps.map((step) => ({ ...step })),
        });
        const split = fitted.blocks[index + 1];
        const s = split.steps.findIndex((step) => step.effort !== 'rest' && step.amount + remainder >= 1);
        if (s >= 0) single = { block: index + 1, step: s, repeat: 1 };
      }
    }
    if (!single) return null;
    at(single).amount += remainder;
    remainder = target - totalOf(fitted);
  }
  if (remainder !== 0) return null;
  return fitted;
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
