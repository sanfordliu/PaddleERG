import type { HeartRateSource } from '@/src/store/workoutRecord';

export interface LiveHeartRateInputs {
  strapConnected: boolean;
  strapBpm: number | null;
  watchLive: boolean;
  watchBpm: number | null;
  ergBpm?: number | null;
}

/** Strap BPM wins, then Apple Watch, then the erg's embedded heart rate. */
export function preferredLiveHeartRate(inputs: LiveHeartRateInputs): {
  bpm: number | null;
  source: 'strap' | 'watch' | 'erg' | null;
} {
  if (inputs.strapConnected && inputs.strapBpm != null) {
    return { bpm: inputs.strapBpm, source: 'strap' };
  }
  if (inputs.watchLive && inputs.watchBpm != null) {
    return { bpm: inputs.watchBpm, source: 'watch' };
  }
  if (inputs.ergBpm != null) return { bpm: inputs.ergBpm, source: 'erg' };
  return { bpm: null, source: null };
}

export function recordedHeartRateSource(inputs: LiveHeartRateInputs): HeartRateSource {
  return preferredLiveHeartRate(inputs).source ?? 'erg';
}
