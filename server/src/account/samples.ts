import { gunzipSync, gzipSync } from 'zlib';

/** 10 minutes at one sample a second: about 30 KB as JSON and 3 KB stored. */
export const SAMPLES_PER_CHUNK = 600;

/** Stored values are whole numbers of 1/scale. `t` is the clock time in ms. */
export const SAMPLE_COLUMNS = {
  t: 1,
  elapsedSeconds: 10,
  distanceMeters: 10,
  strokeRateSpm: 10,
  strokeCount: 1,
  instantaneousPaceSecondsPer500m: 10,
  instantaneousPowerWatts: 1,
  totalEnergyKcal: 10,
  heartRateBpm: 1,
  resistanceLevel: 10,
} as const;

export type SampleColumn = keyof typeof SAMPLE_COLUMNS;
export type SampleChunk = { t: number[] } & {
  [K in Exclude<SampleColumn, 't'>]?: (number | null)[];
};

const COLUMN_NAMES = Object.keys(SAMPLE_COLUMNS) as SampleColumn[];

export function chunkCount(sampleCount: number): number {
  return Math.ceil(sampleCount / SAMPLES_PER_CHUNK);
}

export function chunkLength(sampleCount: number, index: number): number {
  return Math.min(SAMPLES_PER_CHUNK, sampleCount - index * SAMPLES_PER_CHUNK);
}

/** Each value is stored as the change from the last one, which compresses about 60 times. */
export function encodeSamples(chunk: SampleChunk): Uint8Array {
  const deltas: Partial<Record<SampleColumn, (number | null)[]>> = {};
  for (const name of COLUMN_NAMES) {
    const values = chunk[name];
    if (!values?.some((v) => v != null)) continue;
    let previous = 0;
    deltas[name] = values.map((value) => {
      if (value == null) return null;
      const scaled = Math.round(value * SAMPLE_COLUMNS[name]);
      const delta = scaled - previous;
      previous = scaled;
      return delta;
    });
  }
  return gzipSync(JSON.stringify(deltas), { level: 9 });
}

export function decodeSamples(data: Uint8Array): SampleChunk {
  const deltas = JSON.parse(gunzipSync(data).toString('utf8')) as Record<string, (number | null)[]>;
  const chunk: Record<string, (number | null)[]> = {};
  for (const name of COLUMN_NAMES) {
    if (!deltas[name]) continue;
    let total = 0;
    chunk[name] = deltas[name].map((delta) => {
      if (delta == null) return null;
      total += delta;
      return total / SAMPLE_COLUMNS[name];
    });
  }
  return chunk as SampleChunk;
}
