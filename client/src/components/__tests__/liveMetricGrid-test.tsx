import type { ReactElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react-native';
import { PaperProvider } from 'react-native-paper';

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

const mockWindow = { width: 390, height: 844, scale: 2, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => mockWindow,
}));

import { LiveMetricGrid } from '@/src/components/LiveMetricGrid';
import { useAthleteStore } from '@/src/store/athleteStore';
import { useLayoutStore } from '@/src/store/layoutStore';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { paperTheme } from '@/src/theme';
import { meters, paddle, seconds, strokes, workout } from '@/src/workouts/core/__tests__/fixtures';
import { startRun } from '@/src/workouts/core/engine';
import { DEFAULT_TILE_IDS } from '@/src/metrics/catalog';

jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => ({
  __esModule: true,
  default: () => null,
}));

async function renderGrid(ui: ReactElement) {
  return render(<PaperProvider theme={paperTheme}>{ui}</PaperProvider>);
}

function timeRun() {
  const plan = workout([{ repeat: 1, steps: [paddle(seconds(300))] }]);
  return {
    ...startRun(plan, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 }),
    last: { elapsedMs: 40_000, distanceMeters: 0, strokeCount: 0 },
  };
}

function distanceRun() {
  const plan = workout([{ repeat: 1, steps: [paddle(meters(500))] }]);
  return {
    ...startRun(plan, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 }),
    last: { elapsedMs: 126_000, distanceMeters: 320, strokeCount: 0 },
  };
}

function strokeRun() {
  const plan = workout([{ repeat: 1, steps: [paddle(strokes(40))] }]);
  return {
    ...startRun(plan, { elapsedMs: 0, distanceMeters: 0, strokeCount: 0 }),
    last: { elapsedMs: 20_000, distanceMeters: 80, strokeCount: 12 },
  };
}

beforeEach(async () => {
  await cleanup();
  mockMemory.clear();
  mockWindow.width = 390;
  mockWindow.height = 844;
  useLayoutStore.setState({ tileIds: [...DEFAULT_TILE_IDS] });
  useAthleteStore.setState({
    bands: { pace: { enabled: false, lo: null, hi: null, nearMargin: null, userModified: false } },
  });
  useWorkoutStore.setState({ intervalRun: null, phase: 'idle' });
});

afterEach(async () => {
  useWorkoutStore.setState({ intervalRun: null, phase: 'idle' });
  await cleanup();
});

describe('LiveMetricGrid step progress', () => {
  test('shows remaining time clearly on the Time tile', async () => {
    useWorkoutStore.setState({ intervalRun: timeRun(), phase: 'paused' });
    await renderGrid(<LiveMetricGrid metrics={{}} />);
    expect(screen.getByText('Paddle · 5:00')).toBeTruthy();
    expect(screen.getByText('0:40')).toBeTruthy();
    expect(screen.queryByText('Step progress')).toBeNull();
    expect(screen.getByText('4:20 left')).toBeTruthy();
    expect(screen.queryByText(/left of/)).toBeNull();
  });

  test('shows distance progress on the Distance tile', async () => {
    useWorkoutStore.setState({ intervalRun: distanceRun(), phase: 'paused' });
    await renderGrid(<LiveMetricGrid metrics={{}} />);
    expect(screen.queryByText('Step progress')).toBeNull();
    expect(screen.getByText('320 m of 500 m')).toBeTruthy();
  });

  test('shows stroke progress on the Strokes tile', async () => {
    useWorkoutStore.setState({ intervalRun: strokeRun(), phase: 'paused' });
    await renderGrid(<LiveMetricGrid metrics={{}} />);
    expect(screen.queryByText('Step progress')).toBeNull();
    expect(screen.getByText('12 of 40 strokes')).toBeTruthy();
  });

  test('keeps remaining time on the Time tile in a landscape window', async () => {
    mockWindow.width = 1280;
    mockWindow.height = 800;
    useWorkoutStore.setState({ intervalRun: timeRun(), phase: 'paused' });
    await renderGrid(<LiveMetricGrid metrics={{}} />);
    expect(screen.queryByText('Step progress')).toBeNull();
    expect(screen.getByText('4:20 left')).toBeTruthy();
    expect(screen.queryByText(/left of/)).toBeNull();
  });
});
