import type { ReactElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { PaperProvider } from 'react-native-paper';
import { router } from 'expo-router';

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
jest.mock('@/src/ble/adapter', () => ({
  getBleAdapter: () => ({ stopAutoReconnect: () => {}, getRememberedDeviceInfo: () => null }),
  getHrBleAdapter: () => ({ stopAutoReconnect: () => {}, getRememberedDeviceInfo: () => null }),
}));
jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useIsFocused: () => true,
}));

import { useAccountStore } from '@/src/account/accountStore';
import { accountApi } from '@/src/account/api';
import { useCoachingCache } from '@/src/account/coachingCache';
import type { PlanState } from '@/src/account/plan';
import { PlanHome } from '@/src/components/workouts/PlanHome';
import { useAuthStore } from '@/src/store/authStore';
import { paperTheme } from '@/src/theme';

const push = router.push as jest.Mock;

const workout = {
  version: 1 as const,
  id: 'plansession1',
  name: '20:00 at 2:45',
  skipLastRest: true,
  blocks: [
    {
      repeat: 1,
      steps: [
        {
          kind: 'paddle' as const,
          end: { type: 'time' as const, seconds: 1200 },
          target: { type: 'pace' as const, secondsPer500m: 165 },
        },
      ],
    },
  ],
};

const plan: PlanState = {
  accepted: true,
  goal: 'Paddle 5 km this summer',
  weeks: 4,
  daysPerWeek: 2,
  nextIndex: 0,
  sessionCount: 1,
  thresholdPaceSecondsPer500m: 140,
  previousThresholdPaceSecondsPer500m: null,
  pacesUpdated: false,
  sessions: [{ id: 'plansession1', name: workout.name, workout, draft: { blocks: [], why: 'Easy.' } }],
  version: 1,
  updatedAt: 1,
  sport: 'Kayaking',
};

async function renderUi(ui: ReactElement) {
  return render(<PaperProvider theme={paperTheme}>{ui}</PaperProvider>);
}

function signedOut() {
  useAuthStore.setState({
    tokensLoaded: true,
    tokens: null,
    sessionUser: null,
    hydrated: true,
  });
  useAccountStore.setState({ live: true, checked: true });
}

function signedIn() {
  useAuthStore.setState({
    tokensLoaded: true,
    tokens: {
      accessToken: 'a',
      idToken: '',
      refreshToken: 'r',
      expiresAt: Date.now() / 1000 + 3600,
      sub: 'ann',
    },
    sessionUser: { userId: 'ann', email: 'ann@example.com' },
    hydrated: true,
  });
  useAccountStore.setState({ live: true, checked: true });
}

beforeEach(() => {
  push.mockReset();
  useCoachingCache.setState({ userId: null, goal: null, plan: null, activePlanId: null, error: false });
  jest.spyOn(accountApi, 'getPlan').mockResolvedValue({ plan: null });
  jest.spyOn(accountApi, 'getGoals').mockResolvedValue({
    text: null,
    textVersion: null,
    textUpdatedAt: null,
    ai: { available: true, consent: false },
  });
  jest.spyOn(accountApi, 'getBaseline').mockResolvedValue({
    baselines: {},
    pending: [],
    pendingAdjustments: {},
    feedback: null,
  } as never);
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

describe('PlanHome', () => {
  test('asks a signed-out athlete to sign in', async () => {
    signedOut();
    await renderUi(<PlanHome />);

    expect(screen.getByText('Sign in to keep a training plan with your account.')).toBeTruthy();
    fireEvent.press(screen.getByText('Sign in'));
    expect(push).toHaveBeenCalledWith({ pathname: '/sign-in', params: { from: 'plan' } });
  });

  test('offers Create Plan with AI when signed in with no plan', async () => {
    signedIn();
    await renderUi(<PlanHome />);

    await waitFor(() => {
      expect(screen.getByText('No plan yet. Create a plan with AI to set a goal and workouts.')).toBeTruthy();
    });
    expect(screen.getByText('Create Plan with AI')).toBeTruthy();
  });

  test('keeps the running plan when one exists', async () => {
    signedIn();
    jest.spyOn(accountApi, 'getPlan').mockResolvedValue({ plan });
    await renderUi(<PlanHome />);

    await waitFor(() => {
      expect(screen.getByText('Paddle 5 km this summer')).toBeTruthy();
    });
    expect(screen.getByText('Next workout')).toBeTruthy();
    expect(screen.getAllByText('20:00 at 2:45').length).toBeGreaterThan(0);
    expect(screen.queryByText('Create Plan with AI')).toBeNull();
  });
});
