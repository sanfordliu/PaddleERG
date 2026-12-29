import { manual, meters, paddle, rest, seconds } from '@/src/workouts/core/__tests__/fixtures';
import {
  addStep,
  applyAction,
  defaultEnd,
  defaultTarget,
  fromDraft,
  isPlainStep,
  moveItem,
  newRepeatBlock,
  newStepBlock,
  newWorkoutId,
  sameWorkout,
  setKind,
  toDraft,
  updateBlock,
} from '@/src/workouts/draft';
import { parseWorkout, type StepEndType, type StepTargetType } from '@/src/workouts/core/format';

const blocks = [
  { repeat: 1, steps: [paddle(manual)] },
  { repeat: 3, steps: [paddle(meters(500)), rest(seconds(90))] },
];

test('draft keys are unique and leave no trace in the workout', () => {
  const draft = toDraft(blocks);
  const keys = draft.flatMap((b) => [b.key, ...b.steps.map((s) => s.key)]);
  expect(new Set(keys).size).toBe(keys.length);
  expect(fromDraft(draft)).toEqual(blocks);
});

test('moves, duplicates and deletes', () => {
  const draft = toDraft(blocks);
  const [first, second] = draft;
  expect(applyAction(draft, first.key, 'down').map((b) => b.key)).toEqual([second.key, first.key]);
  expect(applyAction(draft, first.key, 'up')).toBe(draft);
  expect(applyAction(draft, second.key, 'down')).toBe(draft);
  expect(applyAction(draft, 'missing', 'delete')).toBe(draft);
  expect(applyAction(draft, first.key, 'delete')).toEqual([second]);

  const copied = applyAction(draft, second.key, 'duplicate');
  expect(fromDraft(copied)).toEqual([blocks[0], blocks[1], blocks[1]]);
  expect(copied[2].key).not.toBe(second.key);
  expect(copied[2].steps[0].key).not.toBe(second.steps[0].key);
});

test('moveItem reorders by key and leaves unknown keys alone', () => {
  const draft = toDraft(blocks);
  const [first, second] = draft;
  expect(moveItem(draft, first.key, second.key).map((b) => b.key)).toEqual([second.key, first.key]);
  expect(moveItem(draft, second.key, first.key).map((b) => b.key)).toEqual([second.key, first.key]);
  expect(moveItem(draft, first.key, first.key)).toBe(draft);
  expect(moveItem(draft, 'missing', second.key)).toBe(draft);
  expect(moveItem(draft, first.key, 'missing')).toBe(draft);
});

test('deleting the last step of a block removes the block', () => {
  const draft = toDraft(blocks);
  const next = updateBlock(draft, draft[0].key, (b) => ({ ...b, steps: [] }));
  expect(next).toEqual([draft[1]]);
});

test('new blocks and steps are valid', () => {
  expect(isPlainStep(newStepBlock())).toBe(true);
  const repeat = newRepeatBlock();
  expect(isPlainStep(repeat)).toBe(false);
  expect(addStep(repeat).steps.map((s) => s.kind)).toEqual(['paddle', 'rest', 'paddle']);
  expect(addStep(newStepBlock()).steps.map((s) => s.kind)).toEqual(['paddle', 'rest']);

  const ends: StepEndType[] = ['time', 'distance', 'strokes', 'manual'];
  const targets: StepTargetType[] = ['pace', 'power', 'strokeRate'];
  const steps = ends.flatMap((end) =>
    targets.map((target) => paddle(defaultEnd(end), defaultTarget(target)))
  );
  const parsed = parseWorkout({
    version: 1,
    id: newWorkoutId(),
    name: 'All',
    skipLastRest: true,
    blocks: [{ repeat: 1, steps }],
  });
  expect(parsed.ok).toBe(true);
});

test('changing a step to rest drops its target', () => {
  const [block] = toDraft([
    { repeat: 1, steps: [paddle(meters(500), { type: 'power', watts: 100 })] },
  ]);
  expect(setKind(block.steps[0], 'rest').target).toBeNull();
  expect(setKind(block.steps[0], 'paddle').target).toEqual({ type: 'power', watts: 100 });
});

test('workout IDs are unique', () => {
  expect(newWorkoutId()).not.toBe(newWorkoutId());
});

test('sameWorkout compares what the athlete can edit', () => {
  const a = { name: 'A', skipLastRest: true, blocks };
  expect(sameWorkout(a, { ...a, blocks: fromDraft(toDraft(blocks)) })).toBe(true);
  expect(sameWorkout(a, { ...a, skipLastRest: false })).toBe(false);
});
