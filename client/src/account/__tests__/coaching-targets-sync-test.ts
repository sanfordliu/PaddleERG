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

import { useAccountStore } from '@/src/account/accountStore';
import { accountApi } from '@/src/account/api';
import { clearCoachingCache, useCoachingCache } from '@/src/account/coachingCache';
import {
  currentCoachingTargets,
  effectiveTarget,
  refreshCoachingTargets,
} from '@/src/account/coachingTargets';
import { useAthleteStore } from '@/src/store/athleteStore';
import { useAuthStore } from '@/src/store/authStore';

let goal: string | null = null;
let offline = false;
const originalFetch = globalThis.fetch;

function signIn(user: string | null) {
  useAuthStore.setState({
    tokens: user
      ? {
          accessToken: `token-${user}`,
          idToken: '',
          refreshToken: 'r',
          expiresAt: Date.now() / 1000 + 3600,
          sub: user,
        }
      : null,
    sessionUser: null,
  });
}

beforeAll(async () => {
  await useCoachingCache.persist.rehydrate();
});

beforeEach(() => {
  signIn('u1');
  clearCoachingCache();
  goal = 'Build endurance';
  offline = false;
  useAccountStore.setState({ live: true, checked: true });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (offline) throw new Error('offline');
    const path = new URL(String(url)).pathname;
    let body: unknown = {};
    if (path === '/api/goals') {
      if (init?.method === 'PUT') {
        goal = JSON.parse(String(init.body)).text || null;
        body = { text: goal, version: 2, updatedAt: 1 };
      } else {
        body = { text: goal, textVersion: 1, textUpdatedAt: 1, ai: { available: false, consent: false } };
      }
    } else if (path === '/api/plan') {
      body = { plan: null };
    } else if (path === '/api/baseline') {
      body = {
        baselines: {},
        pending: [],
        pendingAdjustments: {},
        history: {},
        undo: {},
        earlyRetest: {},
        feedback: null,
        canUpgrade: {},
      };
    } else if (path === '/api/ai') {
      return { status: 204, ok: true, headers: new Headers(), text: async () => '' };
    }
    return {
      status: 200,
      ok: true,
      headers: new Headers(),
      text: async () => JSON.stringify(body),
    };
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  signIn(null);
  clearCoachingCache();
});

test('loads, updates and clears targets with the saved goal', async () => {
  await refreshCoachingTargets('u1');
  const first = currentCoachingTargets('StandUpPaddling');
  expect(first?.goal).toBe('Build endurance');

  await accountApi.putGoals('u1', { text: 'Improve my sprint', version: 1 });
  const second = currentCoachingTargets('StandUpPaddling')!;
  expect(second.targets.pace.lo!).toBeLessThan(first!.targets.pace.lo!);

  const custom = { enabled: true, lo: 200, hi: 210, nearMargin: 5, userModified: true };
  useAthleteStore.getState().setTarget('pace', custom);
  expect(effectiveTarget(custom, 'pace', undefined, second)).toMatchObject({
    ...second.targets.pace,
    userModified: false,
  });
  useAthleteStore.getState().setDerivedTargetEnabled('pace', false);
  const disabled = useAthleteStore.getState().bands.pace!;
  expect(disabled).toEqual({ ...custom, enabled: false });
  expect(effectiveTarget(disabled, 'pace', undefined, second).enabled).toBe(false);
  expect(effectiveTarget(custom, 'pace', undefined, null)).toEqual(custom);

  await accountApi.putGoals('u1', { text: '', version: 2 });
  expect(currentCoachingTargets('StandUpPaddling')).toBeNull();
});

test('keeps cached targets offline and hides them from another account', async () => {
  await refreshCoachingTargets('u1');
  offline = true;
  await refreshCoachingTargets('u1');
  expect(useCoachingCache.getState().error).toBe(true);
  expect(currentCoachingTargets()?.goal).toBe('Build endurance');

  signIn('u2');
  expect(currentCoachingTargets()).toBeNull();
  await refreshCoachingTargets('u2');
  expect(useCoachingCache.getState()).toMatchObject({ userId: 'u2', goal: null, plan: null });

  offline = false;
  signIn('u1');
  await refreshCoachingTargets('u1');
  await accountApi.deleteAi('u1');
  expect(currentCoachingTargets()).toBeNull();
});
