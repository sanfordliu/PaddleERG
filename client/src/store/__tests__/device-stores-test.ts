const mockMemory = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockMemory.get(key) ?? null,
    setItem: async (key: string, value: string) => void mockMemory.set(key, value),
    removeItem: async (key: string) => void mockMemory.delete(key),
    getAllKeys: async () => [...mockMemory.keys()],
  },
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));

import { Platform } from 'react-native';
import { createNativeBleAdapter } from '@/src/ble/nativeStub';
import { createNativeHrBleAdapter } from '@/src/ble/hrNativeStub';
import { getBleAdapter, getHrBleAdapter, isWebBluetoothSupported } from '@/src/ble/adapter';
import { emptyTargetConfig } from '@/src/metrics/bands';
import { useAthleteStore } from '@/src/store/athleteStore';
import { useLayoutStore } from '@/src/store/layoutStore';
import { useWorkoutPreviewStore } from '@/src/workouts/previewStore';
import { livePace, paceBar, stepLine, structuredTileValue } from '@/src/workouts/liveProgress';
import { startRun, stepProgress } from '@/src/workouts/core/engine';
import { meters, paddle, rest, seconds, strokes, workout } from '@/src/workouts/core/__tests__/fixtures';
import {
  pollUpload,
  redeemSession,
  refreshTokens,
  uploadActivity,
} from '@/src/strava/api';
import { cueFor, playCue, primeCues, resumeCues } from '@/src/workouts/cues';

describe('device stores and helpers', () => {
  beforeEach(() => {
    mockMemory.clear();
    useAthleteStore.setState({
      profile: {
        birthYear: null,
        gender: null,
        fitnessLevel: 'intermediate',
        restingHeartRateBpm: null,
      },
    });
    useLayoutStore.getState().resetLayout();
    useWorkoutPreviewStore.getState().setPreview(null);
  });

  test('athlete targets can be set, reset, and defaulted', () => {
    const store = useAthleteStore.getState();
    store.setProfile({ birthYear: 1990, gender: 'female', fitnessLevel: 'beginner' });
    store.setTarget('pace', { ...emptyTargetConfig(), lo: 140, hi: 160, enabled: true });
    expect(useAthleteStore.getState().getTarget('pace').userModified).toBe(true);
    store.setDerivedTargetEnabled('pace', false);
    expect(useAthleteStore.getState().getTarget('pace').enabled).toBe(false);
    store.resetTarget('pace', 'Kayaking');
    expect(useAthleteStore.getState().getTarget('pace').userModified).toBe(false);
    store.setHrZones({ ...useAthleteStore.getState().hrZones, userModified: true });
    store.applyDefaults('Kayaking');
    store.applyDefaults('Rowing', true);
    expect(useAthleteStore.getState().getTarget('missing' as never)).toEqual(emptyTargetConfig());
  });

  test('layout tiles can be reordered and limited', () => {
    const layout = useLayoutStore.getState();
    const first = layout.tileIds[0];
    const second = layout.tileIds[1];
    layout.reorder(0, 1);
    expect(useLayoutStore.getState().tileIds[0]).toBe(second);
    layout.reorderById(second, first);
    layout.swapById(first, second);
    layout.removeTile(first);
    layout.addTile(first);
    layout.addTile(first);
    layout.reorder(-1, 0);
    layout.reorderById(first, first);
    layout.swapById(first, first);
    layout.resetLayout();
    expect(useLayoutStore.getState().tileIds.length).toBeGreaterThan(0);
  });

  test('native BLE stubs refuse a device request', async () => {
    const erg = createNativeBleAdapter();
    const hr = createNativeHrBleAdapter();
    expect(erg.isAvailable()).toBe(false);
    expect(hr.isAvailable()).toBe(false);
    await expect(erg.requestFtmsDevice()).rejects.toThrow(/Native BLE/);
    await expect(hr.requestHeartRateDevice()).rejects.toThrow(/heart rate/);
    expect(await erg.reconnectRememberedDevice()).toBeNull();
    expect(await hr.reconnectRememberedDevice()).toBeNull();
    erg.startAutoReconnect(() => {});
    erg.stopAutoReconnect();
    hr.startAutoReconnect(() => {});
    hr.stopAutoReconnect();
    expect(erg.hasLiveDevice()).toBe(false);
    expect(erg.hasRememberedDevice()).toBe(false);
    expect(erg.getRememberedDeviceInfo()).toBeNull();
    expect(erg.getConnectedDevice()).toBeNull();
    expect(erg.isLinkConnected()).toBe(false);
    erg.setConnectionLostHandler(null);
    await expect(erg.discover()).rejects.toThrow(/Native BLE/);
    await expect(erg.startNotifications(() => undefined)).rejects.toThrow(/Native BLE/);
    await erg.stopNotifications();
    expect(hr.hasLiveDevice()).toBe(false);
    expect(hr.hasRememberedDevice()).toBe(false);
    expect(hr.getRememberedDeviceInfo()).toBeNull();
    expect(hr.getConnectedDevice()).toBeNull();
    expect(hr.isLinkConnected()).toBe(false);
    hr.setConnectionLostHandler(null);
    await expect(hr.startNotifications(() => undefined)).rejects.toThrow(/heart rate/);
    await hr.stopNotifications();
    await hr.disconnect();
    await erg.disconnect();
    expect(getBleAdapter()).toBe(getBleAdapter());
    expect(getHrBleAdapter()).toBe(getHrBleAdapter());
    expect(isWebBluetoothSupported()).toBe(false);
  });

  test('preview store and remaining live progress labels', () => {
    useWorkoutPreviewStore.getState().setPreview({
      workout: workout([{ repeat: 1, steps: [paddle(seconds(60))] }]),
      draft: null,
      why: null,
      source: 'built-in',
      heartRateGuidance: null,
      effortLabels: [],
      thresholdPaceSecondsPer500m: null,
    });
    expect(useWorkoutPreviewStore.getState().preview?.source).toBe('built-in');

    const plan = workout([
      { repeat: 1, steps: [paddle(strokes(20)), rest(seconds(10)), paddle(meters(100))] },
    ]);
    const run = startRun(plan, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 });
    expect(stepLine([{ ...plan.blocks[0].steps[1], blockIndex: 0, stepIndex: 1, round: 1 }], 0)).toBe(
      'Rest'
    );
    const progress = stepProgress({
      ...run,
      last: { elapsedMs: 0, distanceMeters: 0, strokeCount: 8 },
    });
    expect(progress).toBeTruthy();
    expect(structuredTileValue('distance', progress!)).toMatch(/\d+/);
    expect(paceBar({ type: 'power', watts: 100 }, {})).toBeNull();
    expect(paceBar({ type: 'pace', secondsPer500m: 140 }, {})?.mark).toBeNull();
    expect(
      paceBar(
        { type: 'pace', secondsPer500m: 140 },
        { instantaneousPaceSecondsPer500m: 130 },
        { lo: 135, hi: 150, easy: true }
      )?.status
    ).toBe('Ease off to stay easy');
    expect(
      paceBar(
        { type: 'pace', secondsPer500m: 140 },
        { instantaneousPaceSecondsPer500m: 160 },
        { lo: 135, hi: 150, easy: false }
      )?.status
    ).toBe('Behind target');
    expect(livePace({ ...run, done: true }, {})).toBeNull();
  });

  test('cues stay quiet off the web audio path', () => {
    primeCues();
    resumeCues();
    playCue('paddle');
    expect(
      cueFor(
        { phase: 'idle', leadIn: { secondsLeft: 3 }, intervalRun: null, countdown: null },
        { phase: 'idle', leadIn: { secondsLeft: 4 }, intervalRun: null, countdown: null }
      )
    ).toBe('countdown');
  });
});

describe('strava client api', () => {
  const fetchMock = jest.fn();
  const { OS } = Platform;

  beforeEach(() => {
    fetchMock.mockReset();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    Platform.OS = OS;
  });

  test('native redeem uses the session header', async () => {
    Platform.OS = 'ios';
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'a', refresh_token: 'r', expires_at: 1 }),
    });
    await expect(redeemSession('sid')).resolves.toMatchObject({ access_token: 'a' });
    expect(fetchMock.mock.calls[0][1].headers['x-paddleerg-native']).toBe('1');
  });

  test('web redeem posts and refresh/upload report failures', async () => {
    Platform.OS = 'web';
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ access_token: 'a', refresh_token: 'r', expires_at: 1 }),
    });
    await redeemSession('sid');
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');

    fetchMock.mockResolvedValueOnce({ ok: false, status: 502, text: async () => 'nope' });
    await expect(refreshTokens('r')).rejects.toThrow(/Token refresh failed/);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ access_token: 'a2', refresh_token: 'r2', expires_at: 2 }),
    });
    await expect(refreshTokens('r')).resolves.toMatchObject({ access_token: 'a2' });

    fetchMock.mockResolvedValueOnce({ ok: false, status: 400, text: async () => 'bad' });
    await expect(
      uploadActivity({ accessToken: 'a', tcx: '<x/>', name: 'n', sportType: 'Kayaking' })
    ).rejects.toThrow(/Upload failed/);

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: 9, status: 'ready', activity_id: 3 }),
    });
    await expect(
      uploadActivity({
        accessToken: 'a',
        tcx: '<x/>',
        name: 'n',
        sportType: 'Kayaking',
        description: ' note ',
        externalId: 'e1',
      })
    ).resolves.toMatchObject({ id: 9 });
  });

  test('pollUpload stops on activity, error, or timeout', async () => {
    jest.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'processing' }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: 'ready', activity_id: 44 }),
      });
    const pending = pollUpload('a', 1, 3);
    await jest.runAllTimersAsync();
    await expect(pending).resolves.toMatchObject({ activity_id: 44 });

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ status: 'processing' }) });
    const timeout = pollUpload('a', 1, 1);
    await jest.runAllTimersAsync();
    await expect(timeout).resolves.toEqual({ activity_id: null, status: 'timeout' });
    jest.useRealTimers();
  });

  test('athlete storage migrates v1 bands and fills missing profile fields', async () => {
    mockMemory.set(
      'paddleerg-athlete',
      JSON.stringify({
        state: {
          profile: { birthYear: 1990 },
          bands: {
            pace: { enabled: true, greenLo: 140, greenHi: 160, yellowLo: 130, userModified: true },
            spm: { enabled: false },
          },
        },
        version: 1,
      })
    );
    await useAthleteStore.persist.rehydrate();
    expect(useAthleteStore.getState().bands.pace).toMatchObject({
      enabled: true,
      lo: 140,
      hi: 160,
      nearMargin: 10,
      userModified: true,
    });
    expect(useAthleteStore.getState().profile.birthYear).toBe(1990);
  });
});
