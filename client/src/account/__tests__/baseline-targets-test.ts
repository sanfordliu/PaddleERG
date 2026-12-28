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
import {
  allBaselineTargets,
  baselineTargets,
  baselineWorkout,
  convertAiDraft,
  type Baseline,
  type BaselineView,
  type StructuredWorkout,
  type TrainingEffort,
} from '@paddleerg/shared';
import type { PlanState } from '@/src/account/plan';
import { usePlanFollow } from '@/src/account/planFollow';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { startRun } from '@/src/workouts/core/engine';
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

afterEach(() => {
  useWorkoutStore.setState({ phase: 'idle', intervalRun: null, leadIn: null });
  usePlanFollow.setState({ sessionId: null });
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  signIn(null);
  clearCoachingCache();
});


const baseline: Baseline = {
  sport: 'Kayaking',
  protocol: 'standard',
  protocolVersion: 1,
  calculationVersion: 1,
  workoutId: 'test-workout',
  testedAt: Date.now(),
  ergometer: null,
  resistanceLevel: null,
  referenceSpeed: 4,
  thresholdSpeed: 4 / (1 + 40 / 240),
  distanceMeters: 960,
  powerWatts: 140,
  easySpm: 32,
  testSpm: 55,
  easyHeartRateBpm: 120,
  peakHeartRateBpm: 175,
  provisional: true,
  cautious: false,
  spmAdjustments: {},
  evidenceAt: Date.now(),
  lastAdjustedAt: null,
};

function view(b: Baseline | null = baseline): BaselineView {
  return {
    baselines: b ? { Kayaking: b } : {},
    pending: [],
    pendingAdjustments: {},
    history: {},
    undo: {},
    earlyRetest: {},
    feedback: null,
    canUpgrade: {},
  };
}

function training(id: string, effort: TrainingEffort, b: Baseline | null = baseline) {
  const draft = {
    blocks: [
      {
        repeat: 1,
        steps: [
          { effort, endsBy: 'time' as const, amount: 600 },
          { effort: 'rest' as const, endsBy: 'time' as const, amount: 60 },
          { effort: 'easy' as const, endsBy: 'time' as const, amount: 120 },
        ],
      },
    ],
    why: 'Training.',
  };
  const converted = convertAiDraft(draft, { id, thresholdPaceSecondsPer500m: 146 });
  if (!converted.ok) throw new Error('Invalid test workout');
  const workout: StructuredWorkout = {
    ...converted.workout,
    coaching: {
      sport: 'Kayaking',
      efforts: [effort, 'rest', 'easy'],
      ...(b ? { targets: allBaselineTargets(b) } : {}),
    },
  };
  return { id, name: workout.name, workout, draft: converted.draft };
}

function plan(sessions: PlanState['sessions'], b: Baseline | null = baseline): PlanState {
  return {
    accepted: true,
    goal: 'Build endurance',
    weeks: 4,
    daysPerWeek: 3,
    nextIndex: 0,
    sessionCount: sessions.length,
    thresholdPaceSecondsPer500m: b ? Math.round(500 / b.thresholdSpeed) : null,
    previousThresholdPaceSecondsPer500m: null,
    pacesUpdated: false,
    sessions,
    version: 1,
    updatedAt: 1,
    sport: 'Kayaking',
    baseline: b,
  };
}

function live(workout: StructuredWorkout, index = 0) {
  useWorkoutStore.setState({
    phase: 'active',
    leadIn: null,
    intervalRun: { ...startRun(workout, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 }), index },
  });
}

test('uses the baseline for the sport of the plan and preserves manual targets', () => {
  useCoachingCache.setState({
    userId: 'u1',
    goal: 'Build endurance',
    baseline: view(),
    plan: plan([training('a', 'threshold'), training('b', 'steady')]),
  });
  const first = currentCoachingTargets('Rowing')!;
  const threshold = baselineTargets(baseline, 'threshold')!;
  expect(first).toMatchObject({ personalized: true, effort: 'threshold', baselineTest: false });
  expect(first.targets.pace).toMatchObject(threshold.pace);
  expect(first.targets.power).toMatchObject(threshold.power!);
  expect(first.targets.spm).toMatchObject(threshold.spm!);

  const custom = { enabled: true, lo: 200, hi: 210, nearMargin: 5, userModified: true };
  expect(effectiveTarget(custom, 'pace', undefined, first)).toEqual(custom);
  expect(effectiveTarget(undefined, 'pace', undefined, first)).toMatchObject({
    ...threshold.pace,
    enabled: true,
    userModified: false,
  });

  usePlanFollow.setState({ sessionId: 'b' });
  expect(currentCoachingTargets('Rowing')?.effort).toBe('steady');
});

test('changes live targets with each step and leaves standalone workouts unchanged', () => {
  const session = training('a', 'hard');
  useCoachingCache.setState({
    userId: 'u1',
    goal: 'Build endurance',
    baseline: view(),
    plan: plan([session]),
  });
  live(session.workout, 0);
  expect(currentCoachingTargets('Kayaking')?.effort).toBe('hard');
  live(session.workout, 1);
  const rest = currentCoachingTargets('Kayaking')!;
  expect(rest.effort).toBeNull();
  expect(effectiveTarget(undefined, 'pace', undefined, rest)).toMatchObject({
    enabled: false,
    lo: null,
    hi: null,
  });
  live(session.workout, 2);
  expect(currentCoachingTargets('Kayaking')?.effort).toBe('easy');

  useWorkoutStore.setState({
    intervalRun: null,
    leadIn: { workout: session.workout } as never,
  });
  expect(currentCoachingTargets('Kayaking')?.effort).toBe('hard');

  const { coaching: _coaching, ...standalone } = session.workout;
  live(standalone);
  expect(currentCoachingTargets('Kayaking')?.personalized).toBeUndefined();
});

test('disables numeric targets during tests and before a baseline exists', () => {
  const workout = baselineWorkout('t', 'standard', 'Kayaking');
  const testSession = {
    ...training('t', 'easy', null),
    workout,
  };
  useCoachingCache.setState({
    userId: 'u1',
    goal: 'Build endurance',
    baseline: view(null),
    plan: plan([testSession, training('a', 'easy', null)], null),
  });
  const pending = currentCoachingTargets('Kayaking')!;
  expect(pending.baselineTest).toBe(true);
  expect(pending.targets.pace.lo).toBeNull();

  useCoachingCache.setState({
    plan: plan([training('a', 'easy', null)], null),
  });
  expect(currentCoachingTargets('Kayaking')).toMatchObject({
    personalized: true,
    baselineTest: false,
    effort: null,
  });

  live(workout);
  const active = currentCoachingTargets('Kayaking')!;
  const custom = { enabled: true, lo: 200, hi: 210, nearMargin: 5, userModified: true };
  expect(active.baselineTest).toBe(true);
  expect(effectiveTarget(custom, 'pace', undefined, active).enabled).toBe(false);
});

test('limits beginner targets and uses a saved baseline without a plan', () => {
  const beginner: Baseline = { ...baseline, protocol: 'beginner', powerWatts: null };
  useCoachingCache.setState({
    userId: 'u1',
    goal: 'Build endurance',
    baseline: view(beginner),
    plan: plan([training('a', 'hard', beginner)], beginner),
  });
  const result = currentCoachingTargets('Kayaking')!;
  expect(result.effort).toBe('steady');
  expect(result.targets.power.lo).toBeNull();

  useCoachingCache.setState({ plan: null, baseline: view() });
  expect(currentCoachingTargets('Kayaking')).toMatchObject({
    personalized: true,
    effort: 'steady',
  });
  expect(currentCoachingTargets('Rowing')?.personalized).toBeUndefined();
});

test('caches baseline changes and only accepted plan changes', async () => {
  const accepted = plan([training('a', 'easy')]);
  const proposed = { ...accepted, accepted: false };
  const calls: { path: string; body: unknown }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ path, body });
    let reply: unknown = view();
    if (path === '/api/goals') reply = { text: 'Build endurance', textVersion: 1 };
    if (path === '/api/plan') reply = { plan: accepted };
    if (path === '/api/plan/baseline') reply = { plan: body.proposed ? proposed : accepted };
    return {
      status: 200,
      ok: true,
      headers: new Headers(),
      text: async () => JSON.stringify(reply),
    };
  }) as typeof fetch;

  const a = refreshCoachingTargets('u1');
  const b = refreshCoachingTargets('u1');
  const c = refreshCoachingTargets('u1', true);
  await Promise.all([a, b, c]);
  expect(calls.filter((call) => call.path === '/api/baseline')).toHaveLength(2);
  expect(useCoachingCache.getState().baseline?.baselines.Kayaking?.workoutId).toBe('test-workout');

  await accountApi.changeBaseline('u1', { action: 'undo', sport: 'Kayaking' });
  await accountApi.changePlanBaseline('u1', 'gentle', true);
  expect(useCoachingCache.getState().plan?.accepted).toBe(true);
  await accountApi.changePlanBaseline('u1', 'skip');
  expect(useCoachingCache.getState().plan?.accepted).toBe(true);

  globalThis.fetch = (async () => ({
    status: 200,
    ok: true,
    headers: new Headers(),
    text: async () => '{}',
  })) as unknown as typeof fetch;
  await expect(accountApi.getBaseline('u1')).rejects.toThrow('Could not load your baseline.');
  expect(useCoachingCache.getState().baseline?.baselines.Kayaking).toBeDefined();

  useAccountStore.setState({ live: false });
  await refreshCoachingTargets('u1');
  expect(currentCoachingTargets()).toBeNull();
});
