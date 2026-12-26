import { decodeSamples, encodeSamples } from '../samples';
import { samples } from './fixtures';

test('samples survive storage exactly, including gaps', () => {
  const chunk = samples(600);
  expect(decodeSamples(encodeSamples(chunk))).toEqual(chunk);
});

test('columns with no readings take no space', () => {
  const stored = encodeSamples({ t: [1, 2], heartRateBpm: [null, null], strokeCount: [null, 4] });
  expect(decodeSamples(stored)).toEqual({ t: [1, 2], strokeCount: [null, 4] });
});

test('a 10 minute chunk is far below the 400 KB item limit', () => {
  const noisy = samples(600);
  for (const [name, values] of Object.entries(noisy)) {
    if (name !== 't') values?.forEach((_, i) => (values[i] = Math.random() * 1e9));
  }
  expect(encodeSamples(samples(600)).byteLength).toBeLessThan(8_000);
  expect(encodeSamples(noisy).byteLength).toBeLessThan(100_000);
});
