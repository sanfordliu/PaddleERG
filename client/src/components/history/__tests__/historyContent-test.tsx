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

import { useAccountStore } from '@/src/account/accountStore';
import { AccountRequestError, accountApi } from '@/src/account/api';
import { useHistoryStore } from '@/src/account/historyStore';
import { usePendingStore } from '@/src/account/pendingStore';
import type { AccountWorkout } from '@/src/account/types';
import { HistoryContent } from '@/src/components/history/HistoryContent';
import { LogHome } from '@/src/components/history/LogHome';
import { useAuthStore } from '@/src/store/authStore';
import { paperTheme } from '@/src/theme';

jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
}));

const push = router.push as jest.Mock;

const workout: AccountWorkout = {
  id: 'w1',
  savedAt: 1,
  sampleChunks: 1,
  effortRating: 6,
  notes: null,
  excludedFromBands: false,
  calculated: null,
  sampleCount: 10,
  summary: {
    formatVersion: 1,
    appVersion: null,
    source: 'paddleerg',
    sportType: 'Kayaking',
    startedAt: Date.parse('2026-06-01T12:00:00Z'),
    endedAt: Date.parse('2026-06-01T12:20:00Z'),
    timeZone: null,
    activeSeconds: 1200,
    totalsFrom: 'session',
    distanceMeters: 4000,
    strokeCount: 400,
    energyKcal: 80,
    averagePaceSecondsPer500m: 150,
    bestPaceSecondsPer500m: 140,
    averagePowerWatts: 90,
    bestPowerWatts: 110,
    averageStrokeRateSpm: 28,
    bestStrokeRateSpm: 32,
    heartRateSource: 'strap',
    averageHeartRateBpm: 140,
    maxHeartRateBpm: 160,
    heartRateGoodShare: 1,
    ergName: 'Kayak erg',
    resistanceLevel: 4,
    plannedName: 'Steady 20:00',
  },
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
  useHistoryStore.setState({
    user: 'ann',
    workouts: [],
    cursor: null,
    status: 'idle',
    error: null,
  });
}

beforeEach(() => {
  jest.spyOn(accountApi, 'list').mockReset();
  push.mockReset();
  usePendingStore.setState({ pending: [], blocked: null, loaded: true });
  useHistoryStore.setState({
    user: null,
    workouts: [],
    cursor: null,
    status: 'idle',
    error: null,
  });
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

describe('HistoryContent', () => {
  test('asks a signed-out athlete to sign in, and Log returns there after', async () => {
    signedOut();
    await renderUi(<HistoryContent signInFrom="log" />);

    expect(screen.getByText('Sign in to see the workouts in your account.')).toBeTruthy();
    fireEvent.press(screen.getByText('Sign in'));
    expect(push).toHaveBeenCalledWith({ pathname: '/sign-in', params: { from: 'log' } });
  });

  test('shows loading until accounts are known', async () => {
    useAuthStore.setState({ tokensLoaded: false, tokens: null, sessionUser: null });
    useAccountStore.setState({ live: false, checked: false });
    await renderUi(<HistoryContent />);
    expect(screen.getByLabelText('Loading history')).toBeTruthy();
  });

  test('says accounts are unavailable after the check', async () => {
    useAuthStore.setState({ tokensLoaded: true, tokens: null, sessionUser: null });
    useAccountStore.setState({ live: false, checked: true });
    await renderUi(<HistoryContent />);
    expect(screen.getByText('Accounts are not available right now.')).toBeTruthy();
  });

  test('shows the empty list after a successful load', async () => {
    signedIn();
    jest.spyOn(accountApi, 'list').mockResolvedValue({ workouts: [], cursor: null });
    await renderUi(<HistoryContent />);
    await waitFor(() => {
      expect(screen.getByText('No workouts yet. Finish a workout and it shows up here.')).toBeTruthy();
    });
  });

  test('opens a finished workout from the list', async () => {
    signedIn();
    jest.spyOn(accountApi, 'list').mockResolvedValue({ workouts: [workout], cursor: null });
    await renderUi(<HistoryContent />);
    const row = await screen.findByLabelText(/Steady 20:00/);
    fireEvent.press(row);
    expect(push).toHaveBeenCalledWith({ pathname: '/history/[id]', params: { id: 'w1' } });
  });

  test('keeps the offline notice on the list', async () => {
    signedIn();
    jest
      .spyOn(accountApi, 'list')
      .mockRejectedValue(new AccountRequestError('offline', 'Could not reach the server.'));
    await renderUi(<HistoryContent />);
    await waitFor(() => {
      expect(
        screen.getByText('You’re offline. Your history loads when you’re connected again.')
      ).toBeTruthy();
    });
  });

  test('shows a load error and retries', async () => {
    signedIn();
    jest
      .spyOn(accountApi, 'list')
      .mockRejectedValueOnce(new AccountRequestError('retry', 'Server busy.'))
      .mockResolvedValueOnce({ workouts: [], cursor: null });
    await renderUi(<HistoryContent />);
    await waitFor(() => {
      expect(screen.getByText('Couldn’t load your history. Server busy.')).toBeTruthy();
    });
    fireEvent.press(screen.getByText('Try again'));
    await waitFor(() => {
      expect(screen.getByText('No workouts yet. Finish a workout and it shows up here.')).toBeTruthy();
    });
  });
});

describe('LogHome', () => {
  test('reuses the finished-workout list without a repeated page heading', async () => {
    signedOut();
    await renderUi(<LogHome />);
    expect(screen.queryByText('Log')).toBeNull();
    expect(screen.getByText('Sign in to see the workouts in your account.')).toBeTruthy();
  });
});
