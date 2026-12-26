import { samplesUpload, workoutChanges, workoutUpload } from '../schema';
import { workout } from './fixtures';

const accepts = (input: unknown) => workoutUpload.safeParse(input).success;

test('accepts a full workout, and an older one with little recorded', () => {
  const full = workout(600);
  expect(accepts(full)).toBe(true);
  const empty = Object.fromEntries(Object.keys(full.summary).map((key) => [key, null]));
  expect(
    accepts({
      ...full,
      summary: {
        ...empty,
        formatVersion: 1,
        source: 'paddleerg',
        startedAt: 0,
        endedAt: 5,
        activeSeconds: 0,
        totalsFrom: 'unverified',
      },
      effortRating: null,
      notes: null,
      calculated: null,
      detail: { pauses: [], structured: null, bands: null },
    })
  ).toBe(true);
});

test('totals must say whether they can be trusted', () => {
  const full = workout(600);
  const { totalsFrom: _totalsFrom, ...summary } = full.summary;
  expect(accepts({ ...full, summary })).toBe(false);
});

test('rejects unknown fields instead of losing them silently', () => {
  const full = workout(600);
  expect(accepts({ ...full, userId: 'someone-else' })).toBe(false);
  expect(accepts({ ...full, summary: { ...full.summary, newField: 1 } })).toBe(false);
});

test('rejects oversized and deeply nested results', () => {
  const full = workout(600);
  expect(accepts({ ...full, calculated: { version: 1, text: 'x'.repeat(9000) } })).toBe(false);
  const nested = JSON.parse('['.repeat(50_000) + ']'.repeat(50_000));
  expect(accepts({ ...full, calculated: { version: 1, nested } })).toBe(false);
  expect(accepts({ ...full, sampleCount: 86_401 })).toBe(false);
  expect(accepts({ ...full, notes: 'x'.repeat(2001) })).toBe(false);
});

test('an oversized array is refused without checking its items', () => {
  const full = workout(600);
  const input = { ...full, detail: { ...full.detail, pauses: Array(200_000).fill(0) } };
  const result = workoutUpload.safeParse(input);
  expect(result.error?.issues.map((i) => i.message)).toEqual(['Must have 0 to 2000 items']);
});

test('sample columns must line up', () => {
  const uploadId = 'b3f0f1de-52a4-4a3c-9c53-0f6b7f0e6a11';
  const ok = (samples: unknown) => samplesUpload.safeParse({ uploadId, samples }).success;
  expect(ok({ t: [1, 2], strokeCount: [1, null] })).toBe(true);
  expect(ok({ t: [1, 2], strokeCount: [1] })).toBe(false);
  expect(ok({ t: [] })).toBe(false);
  expect(ok({ t: Array(601).fill(1) })).toBe(false);
  expect(ok({ t: [1], rawFlags: [1] })).toBe(false);
});

test('an edit must change something it is allowed to change', () => {
  expect(workoutChanges.safeParse({ effortRating: 7.5 }).success).toBe(true);
  expect(workoutChanges.safeParse({}).success).toBe(false);
  expect(workoutChanges.safeParse({ sampleCount: 1 }).success).toBe(false);
});
