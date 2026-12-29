import type {
  StepEnd,
  StepEndType,
  StepTarget,
  StepTargetType,
  StructuredWorkout,
  WorkoutBlock,
  WorkoutStep,
} from './core/format';

/** Builder state: the format plus keys, so rows keep their identity when moved. */
export interface DraftStep extends WorkoutStep {
  key: string;
}
export interface DraftBlock extends WorkoutBlock {
  key: string;
  steps: DraftStep[];
}

let nextKey = 0;
const newKey = () => `k${nextKey++}`;

export function newWorkoutId(): string {
  // randomUUID is missing on plain http pages other than localhost, and in Hermes.
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function toDraft(blocks: WorkoutBlock[]): DraftBlock[] {
  return blocks.map((block) => ({
    ...block,
    key: newKey(),
    steps: block.steps.map((step) => ({ ...step, key: newKey() })),
  }));
}

export function fromDraft(blocks: DraftBlock[]): WorkoutBlock[] {
  return blocks.map(({ repeat, steps }) => ({
    repeat,
    steps: steps.map(({ kind, end, target }) => ({ kind, end, target })),
  }));
}

export function defaultEnd(type: StepEndType): StepEnd {
  switch (type) {
    case 'time':
      return { type, seconds: 120 };
    case 'distance':
      return { type, meters: 500 };
    case 'strokes':
      return { type, count: 50 };
    case 'manual':
      return { type };
  }
}

export function defaultTarget(type: StepTargetType): StepTarget {
  switch (type) {
    case 'pace':
      return { type, secondsPer500m: 150 };
    case 'power':
      return { type, watts: 100 };
    case 'strokeRate':
      return { type, spm: 50 };
  }
}

const paddleStep = (): WorkoutStep => ({ kind: 'paddle', end: defaultEnd('time'), target: null });
const restStep = (): WorkoutStep => ({ kind: 'rest', end: defaultEnd('time'), target: null });

export function newStepBlock(): DraftBlock {
  return toDraft([{ repeat: 1, steps: [paddleStep()] }])[0];
}

export function newRepeatBlock(repeat = 5): DraftBlock {
  return toDraft([{ repeat, steps: [paddleStep(), restStep()] }])[0];
}

/** A block of one step done once is shown as a plain step, not a repeat. */
export function isPlainStep(block: WorkoutBlock): boolean {
  return block.repeat === 1 && block.steps.length === 1;
}

export type ItemAction = 'up' | 'down' | 'duplicate' | 'delete';

function withFreshKeys<T extends DraftStep | DraftBlock>(item: T): T {
  return 'steps' in item
    ? { ...item, key: newKey(), steps: item.steps.map(withFreshKeys) }
    : { ...item, key: newKey() };
}

export function applyAction<T extends DraftStep | DraftBlock>(
  items: T[],
  key: string,
  action: ItemAction
): T[] {
  const i = items.findIndex((item) => item.key === key);
  if (i < 0) return items;
  const next = [...items];
  if (action === 'delete') next.splice(i, 1);
  else if (action === 'duplicate') next.splice(i + 1, 0, withFreshKeys(items[i]));
  else {
    const to = action === 'up' ? i - 1 : i + 1;
    if (to < 0 || to >= items.length) return items;
    [next[i], next[to]] = [next[to], next[i]];
  }
  return next;
}

/** Moves the item with `fromKey` to the index currently held by `toKey`. */
export function moveItem<T extends { key: string }>(items: T[], fromKey: string, toKey: string): T[] {
  const from = items.findIndex((item) => item.key === fromKey);
  const to = items.findIndex((item) => item.key === toKey);
  if (from < 0 || to < 0 || from === to) return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function updateBlock(
  blocks: DraftBlock[],
  key: string,
  update: (block: DraftBlock) => DraftBlock
): DraftBlock[] {
  return blocks.map((b) => (b.key === key ? update(b) : b)).filter((b) => b.steps.length > 0);
}

/** Adds what the block is missing first: a rest after paddling, otherwise a paddle step. */
export function addStep(block: DraftBlock): DraftBlock {
  const last = block.steps[block.steps.length - 1];
  const step = last?.kind === 'paddle' ? restStep() : paddleStep();
  return { ...block, steps: [...block.steps, { ...step, key: newKey() }] };
}

export function setKind(step: DraftStep, kind: WorkoutStep['kind']): DraftStep {
  return { ...step, kind, target: kind === 'rest' ? null : step.target };
}

export function sameWorkout(
  a: Pick<StructuredWorkout, 'name' | 'blocks' | 'skipLastRest'>,
  b: Pick<StructuredWorkout, 'name' | 'blocks' | 'skipLastRest'>
): boolean {
  const pick = (w: typeof a) => JSON.stringify([w.name, w.blocks, w.skipLastRest]);
  return pick(a) === pick(b);
}
