import {
  friendlyShareStatus,
  getAwaitingShareAfterConnect,
  setAwaitingShareAfterConnect,
  sharePayloadFromSummary,
  shareSavedWorkout,
  shareStatusTone,
  shareUploadSucceeded,
  shouldOfferShareRetry,
  shouldShareOnSave,
} from '@/src/store/saveShare';

const mockMemory = new Map<string, string>();

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockMemory.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      mockMemory.set(key, value);
    },
    removeItem: async (key: string) => {
      mockMemory.delete(key);
    },
  },
}));

describe('awaiting share after connect', () => {
  beforeEach(() => {
    mockMemory.clear();
  });

  test('remembers a saved workout that still needs Strava after connect', async () => {
    expect(await getAwaitingShareAfterConnect()).toBe(false);
    await setAwaitingShareAfterConnect(true);
    expect(await getAwaitingShareAfterConnect()).toBe(true);
    await setAwaitingShareAfterConnect(false);
    expect(await getAwaitingShareAfterConnect()).toBe(false);
  });
});

describe('shouldShareOnSave', () => {
  test('uploads only when save succeeded and Share is on', () => {
    expect(shouldShareOnSave(true, true)).toBe(true);
    expect(shouldShareOnSave(true, false)).toBe(false);
    expect(shouldShareOnSave(false, true)).toBe(false);
    expect(shouldShareOnSave(false, false)).toBe(false);
  });
});

describe('sharePayloadFromSummary', () => {
  test('builds the same Strava payload the old share screen used', () => {
    const startedAt = Date.parse('2026-01-01T12:00:00.000Z');
    const workout = {
      startedAt,
      endedAt: startedAt + 120_000,
      metrics: { elapsedSeconds: 120, distanceMeters: 400 },
      samples: [{ t: startedAt, metrics: { distanceMeters: 0 } }],
    };

    const payload = sharePayloadFromSummary(workout, 'Kayaking');
    expect(payload).toEqual({
      name: `paddleerg ${new Date(startedAt).toLocaleString()}`,
      startedAt,
      endedAt: startedAt + 120_000,
      metrics: workout.metrics,
      samples: workout.samples,
      sportType: 'Kayaking',
    });
  });
});

describe('shareSavedWorkout', () => {
  test('uploads the saved summary without waiting on another screen', async () => {
    const startedAt = Date.parse('2026-01-01T12:00:00.000Z');
    const shareWorkout = jest.fn(async () => 42);
    await shareSavedWorkout(
      {
        startedAt,
        endedAt: startedAt + 60_000,
        metrics: { elapsedSeconds: 60 },
        samples: [],
      },
      'Rowing',
      shareWorkout
    );

    expect(shareWorkout).toHaveBeenCalledTimes(1);
    expect(shareWorkout).toHaveBeenCalledWith(
      expect.objectContaining({
        startedAt,
        sportType: 'Rowing',
        samples: [],
      })
    );
  });
});

describe('shouldOfferShareRetry', () => {
  test('offers retry only after a saved share-on workout that has not uploaded', () => {
    expect(shouldOfferShareRetry(true, true, true, 'Upload error: boom')).toBe(true);
    expect(shouldOfferShareRetry(true, true, true, 'Connected to Strava')).toBe(true);
    expect(shouldOfferShareRetry(true, true, true, null)).toBe(true);
    expect(shouldOfferShareRetry(true, true, true, 'Uploading to Strava…')).toBe(false);
    expect(shouldOfferShareRetry(true, true, true, 'Uploaded activity #9')).toBe(false);
    expect(shouldOfferShareRetry(true, true, false, 'Upload error: boom')).toBe(false);
    expect(shouldOfferShareRetry(true, false, true, 'Upload error: boom')).toBe(false);
    expect(shouldOfferShareRetry(false, true, true, 'Upload error: boom')).toBe(false);
    expect(shareUploadSucceeded('Uploaded activity #9')).toBe(true);
  });
});

describe('friendlyShareStatus', () => {
  test('maps upload progress, success, and error copy', () => {
    expect(shareStatusTone('Uploading to Strava…')).toBe('info');
    expect(shareStatusTone('Uploaded activity #9')).toBe('success');
    expect(shareStatusTone('Upload error: Not connected to Strava')).toBe('error');
    expect(friendlyShareStatus('Uploading to Strava…')).toBe('Uploading to Strava…');
    expect(friendlyShareStatus('Uploaded activity #9')).toBe('Uploaded to Strava (activity 9).');
    expect(friendlyShareStatus('Upload error: Not connected to Strava')).toBe(
      'Not connected to Strava'
    );
    expect(friendlyShareStatus('Upload status: processing')).toBe('processing');
  });
});
