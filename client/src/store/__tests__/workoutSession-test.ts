import {
  applyDeviceReading,
  elapsedFromStart,
  finishSession,
  idleSessionReset,
  pauseSession,
  resumeSession,
  withSessionAveragePace,
  withWorkoutElapsed,
} from '@/src/store/workoutSession';

describe('workoutSession', () => {
  const now = Date.parse('2026-01-01T12:10:00.000Z');
  const startedAt = Date.parse('2026-01-01T12:00:00.000Z');

  test('elapsedFromStart uses wall clock seconds', () => {
    expect(elapsedFromStart(startedAt, now)).toBe(600);
    expect(elapsedFromStart(null, now)).toBe(0);
  });

  test('withWorkoutElapsed only overrides while active', () => {
    expect(
      withWorkoutElapsed({ elapsedSeconds: 1, instantaneousPowerWatts: 100 }, 'active', startedAt, now)
    ).toEqual({ elapsedSeconds: 600, instantaneousPowerWatts: 100 });
    expect(
      withWorkoutElapsed({ elapsedSeconds: 42, instantaneousPowerWatts: 100 }, 'paused', startedAt, now)
    ).toEqual({ elapsedSeconds: 42, instantaneousPowerWatts: 100 });
  });

  test('withWorkoutElapsed keeps frozen elapsed while paused', () => {
    expect(
      withWorkoutElapsed(
        { elapsedSeconds: 999, instantaneousPowerWatts: 100 },
        'paused',
        startedAt,
        now,
        42
      )
    ).toEqual({ elapsedSeconds: 42, instantaneousPowerWatts: 100 });
  });

  test('pauseSession freezes elapsed from startedAt', () => {
    const paused = pauseSession(
      {
        phase: 'active',
        startedAt,
        metrics: { instantaneousPowerWatts: 120, elapsedSeconds: 10 },
        samples: [{ t: startedAt, metrics: { instantaneousPowerWatts: 120 } }],
      },
      now
    );
    expect(paused).toEqual({
      phase: 'paused',
      metrics: { instantaneousPowerWatts: 120, elapsedSeconds: 600 },
      frozenElapsedMs: 600_000,
    });
    expect(pauseSession({ phase: 'paused', startedAt, metrics: {}, samples: [] }, now)).toBeNull();
  });

  test('resumeSession rebases startedAt so elapsed stays correct', () => {
    const resumed = resumeSession(
      {
        phase: 'paused',
        startedAt,
        metrics: { elapsedSeconds: 600, instantaneousPowerWatts: 90 },
        samples: [],
      },
      now
    );
    expect(resumed).toEqual({
      phase: 'active',
      startedAt: now - 600_000,
      metrics: { elapsedSeconds: 600, instantaneousPowerWatts: 90 },
      frozenElapsedMs: null,
    });
    expect(elapsedFromStart(resumed!.startedAt, now)).toBe(600);
  });

  test('finishSession from paused does not inflate duration with wall gap', () => {
    const finished = finishSession(
      {
        phase: 'paused',
        startedAt,
        metrics: { elapsedSeconds: 300, distanceMeters: 1000 },
        samples: [{ t: startedAt, metrics: { distanceMeters: 1000 } }],
      },
      now
    );
    expect(finished).not.toBeNull();
    expect(finished!.metrics.elapsedSeconds).toBe(300);
    expect(finished!.lastSavedSummary.endedAt - finished!.lastSavedSummary.startedAt).toBe(
      300_000
    );
    expect(finished!.lastSavedSummary.samples).toHaveLength(1);
  });

  test('finishSession from active uses wall elapsed', () => {
    const finished = finishSession(
      {
        phase: 'active',
        startedAt,
        metrics: { elapsedSeconds: 1 },
        samples: [],
      },
      now
    );
    expect(finished!.metrics.elapsedSeconds).toBe(600);
    expect(finished!.lastSavedSummary.startedAt).toBe(startedAt);
    expect(finished!.lastSavedSummary.endedAt).toBe(startedAt + 600_000);
    expect(finished!.startedAt).toBe(startedAt);
  });

  test('resumeSession can continue an unsaved finished workout', () => {
    const resumed = resumeSession(
      {
        phase: 'finished',
        startedAt,
        metrics: { elapsedSeconds: 300, distanceMeters: 1000 },
        samples: [],
      },
      now
    );
    expect(resumed).toEqual({
      phase: 'active',
      startedAt: now - 300_000,
      metrics: { elapsedSeconds: 300, distanceMeters: 1000 },
      frozenElapsedMs: null,
    });
  });

  test('pausing and resuming keeps part seconds', () => {
    const paused = pauseSession({ phase: 'active', startedAt: now - 1700, metrics: {}, samples: [] }, now);
    const resumed = resumeSession({ ...paused!, startedAt: null, samples: [] }, now + 60_000);
    expect(paused!.metrics.elapsedSeconds).toBe(1);
    expect(resumed!.startedAt).toBe(now + 60_000 - 1700);
  });

  test('idleSessionReset clears progress and optionally keeps HR', () => {
    expect(idleSessionReset(null)).toEqual({
      phase: 'idle',
      startedAt: null,
      samples: [],
      lastSavedSummary: null,
      sessionSaved: false,
      savedTo: null,
      keptElsewhere: false,
      sessionOwner: null,
      metrics: {},
      error: null,
      frozenElapsedMs: null,
      intervalRun: null,
      countdown: null,
    });
    expect(idleSessionReset(142).metrics).toEqual({ heartRateBpm: 142 });
  });

  describe('applyDeviceReading', () => {
    test('counts only increases after the first reading', () => {
      const first = applyDeviceReading({}, { distanceMeters: 500, strokeCount: 100 }, {}, 'active');
      expect(first.metrics).toMatchObject({ distanceMeters: 0, strokeCount: 0 });

      const second = applyDeviceReading(
        first.metrics,
        { distanceMeters: 560, strokeCount: 110, instantaneousPowerWatts: 120 },
        first.lastDevice,
        'active'
      );
      expect(second.metrics).toEqual({
        distanceMeters: 60,
        strokeCount: 10,
        instantaneousPowerWatts: 120,
      });
    });

    test('shows raw totals while idle and uses them as the baseline', () => {
      const idle = applyDeviceReading({}, { distanceMeters: 340 }, {}, 'idle');
      expect(idle.metrics.distanceMeters).toBe(340);
      const active = applyDeviceReading({}, { distanceMeters: 343 }, idle.lastDevice, 'active');
      expect(active.metrics.distanceMeters).toBe(3);
    });

    test('holds totals while paused but keeps live values moving', () => {
      const paused = applyDeviceReading(
        { distanceMeters: 60 },
        { distanceMeters: 590, instantaneousPowerWatts: 80 },
        { distanceMeters: 560 },
        'paused'
      );
      expect(paused.metrics).toEqual({ distanceMeters: 60, instantaneousPowerWatts: 80 });
      const resumed = applyDeviceReading(
        paused.metrics,
        { distanceMeters: 594 },
        paused.lastDevice,
        'active'
      );
      expect(resumed.metrics.distanceMeters).toBe(64);
    });

    test('leaves a finished session alone', () => {
      const current = { distanceMeters: 60, instantaneousPowerWatts: 100 };
      const applied = applyDeviceReading(
        current,
        { distanceMeters: 900, instantaneousPowerWatts: 5 },
        { distanceMeters: 560 },
        'finished'
      );
      expect(applied.metrics).toBe(current);
      expect(applied.lastDevice.distanceMeters).toBe(900);
    });

    test('keeps climbing after the erg resets', () => {
      const reset = applyDeviceReading(
        { distanceMeters: 560 },
        { distanceMeters: 8 },
        { distanceMeters: 560 },
        'active'
      );
      expect(reset.metrics.distanceMeters).toBe(568);
      const next = applyDeviceReading(
        reset.metrics,
        { distanceMeters: 40 },
        reset.lastDevice,
        'active'
      );
      expect(next.metrics.distanceMeters).toBe(600);
    });

    test('ignores a small step back', () => {
      const late = applyDeviceReading(
        { distanceMeters: 100 },
        { distanceMeters: 598 },
        { distanceMeters: 600 },
        'active'
      );
      expect(late.metrics.distanceMeters).toBe(100);
      const next = applyDeviceReading(
        late.metrics,
        { distanceMeters: 603 },
        late.lastDevice,
        'active'
      );
      expect(next.metrics.distanceMeters).toBe(103);
    });
  });

  test('average pace comes from session totals, not the erg', () => {
    const metrics = { elapsedSeconds: 60, distanceMeters: 200, averagePaceSecondsPer500m: 99 };
    expect(withSessionAveragePace(metrics, 'active').averagePaceSecondsPer500m).toBe(150);
    expect(withSessionAveragePace(metrics, 'idle').averagePaceSecondsPer500m).toBe(99);
    expect(
      withSessionAveragePace({ ...metrics, distanceMeters: 0 }, 'active').averagePaceSecondsPer500m
    ).toBeUndefined();
  });
});
