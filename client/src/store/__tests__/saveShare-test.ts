import {
  friendlyShareStatus,
  sharePayloadFromSummary,
  shareSavedWorkout,
  shareStatusTone,
  shouldShareOnSave,
} from '@/src/store/saveShare';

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
