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
import { defaultHrZonesConfig } from '@/src/metrics/bands';
import { EMPTY_TRAINING } from '@/src/metrics/trainingBands';
import { useAuthStore } from '@/src/store/authStore';
import { accountApi } from '../api';
import { ageRangeOf, bandExplainPayload } from '../bandExplain';

test('age is sent as a range, never a birth year', () => {
  const now = new Date('2026-12-27');
  expect(ageRangeOf(2010, now)).toBe('under-20');
  expect(ageRangeOf(2000, now)).toBe('20-29');
  expect(ageRangeOf(1990, now)).toBe('30-39');
  expect(ageRangeOf(1980, now)).toBe('40-49');
  expect(ageRangeOf(1970, now)).toBe('50-59');
  expect(ageRangeOf(1960, now)).toBe('60-69');
  expect(ageRangeOf(1940, now)).toBe('70-plus');
  expect(ageRangeOf(null, now)).toBeNull();
});

test('starting, cautious and measured heart-rate payloads stay numeric', () => {
  const now = Date.parse('2026-12-27');
  const zones = defaultHrZonesConfig();
  const starting = bandExplainPayload(
    'Kayaking',
    EMPTY_TRAINING,
    { birthYear: null, manualMaxHr: null },
    zones,
    now
  );
  expect(starting.paceStatus).toBe('starting');
  expect(starting.maxHeartRateBpm).toBeNull();
  expect(starting.heartRateZones).toEqual([]);

  const cautious = bandExplainPayload(
    'Canoeing',
    {
      ...EMPTY_TRAINING,
      bands: {
        Canoeing: { value: 150, evidenceAt: 1, confident: false },
        maxHr: { value: 188, evidenceAt: 1 },
      },
      efforts: [
        {
          id: 'effort-1',
          sportType: 'Canoeing',
          endedAt: now,
          effortRating: 8,
          activeSeconds: 1200,
          bestSpeed: { 1200: 3 },
          even: true,
          sustainedHr: 160,
          peakHr: 170,
        },
      ],
    },
    { birthYear: 1988, manualMaxHr: 190 },
    zones,
    now
  );
  expect(cautious.maxHeartRateSource).toBe('user');
  expect(cautious.paceBands).toHaveLength(4);

  const measured = bandExplainPayload(
    'StandUpPaddling',
    {
      ...EMPTY_TRAINING,
      bands: { maxHr: { value: 182, evidenceAt: 1 } },
    },
    { birthYear: null, manualMaxHr: null },
    zones,
    now
  );
  expect(measured.maxHeartRateSource).toBe('measured');
});

test('the explanation payload has finished numbers and no identifiers', () => {
  const payload = bandExplainPayload(
    'Rowing',
    {
      ...EMPTY_TRAINING,
      bands: { Rowing: { value: 140, evidenceAt: 1, confident: true } },
    },
    { birthYear: 1990, manualMaxHr: null },
    defaultHrZonesConfig(),
    Date.parse('2026-12-27')
  );
  bandExplainPayload('Rowing', EMPTY_TRAINING, { birthYear: null, manualMaxHr: null }, defaultHrZonesConfig());
  expect(payload.thresholdPaceSecondsPer500m).toBe(140);
  expect(payload.paceStatus).toBe('out_of_date');
  expect(payload.ageRange).toBe('30-39');
  expect(JSON.stringify(payload)).not.toMatch(/1990|birthYear|email|strava|sample/i);
});

test('account AI helpers call the signed-in routes', async () => {
  Platform.OS = 'ios';
  useAuthStore.setState({
    tokens: {
      accessToken: 'token-user-1',
      idToken: '',
      refreshToken: 'r',
      expiresAt: Date.now() / 1000 + 3600,
      sub: 'user-1',
    },
  });
  const calls: { url: string; method: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET' });
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () =>
        JSON.stringify({
          available: false,
          consent: false,
          usage: {},
          explanation: null,
          notice: null,
        }),
    } as Response;
  }) as typeof fetch;
  try {
    await accountApi.getAi('user-1');
    await accountApi.putAiConsent('user-1', true);
    await accountApi.explainBands('user-1', { sport: 'Rowing' });
    await accountApi.deleteAi('user-1');
  } finally {
    globalThis.fetch = original;
  }
  expect(calls.map((c) => `${c.method} ${c.url}`).join('\n')).toContain('/api/ai');
});
