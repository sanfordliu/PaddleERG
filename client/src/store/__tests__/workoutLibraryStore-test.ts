import { sortStoredWorkouts, useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import { paddle, seconds, workout } from '@/src/workouts/core/__tests__/fixtures';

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

const KEY = 'paddleerg-workout-library';
const first = workout([{ repeat: 1, steps: [paddle(seconds(60))] }]);
const second = { ...first, id: 'w2', name: 'Second' };
const library = () => useWorkoutLibraryStore.getState();

beforeEach(() =>
  useWorkoutLibraryStore.setState({ workouts: [], unreadable: [], deletedIds: [], aiById: {} })
);

test('adds new workouts first and replaces by ID', () => {
  library().saveWorkout(first);
  library().saveWorkout(second);
  library().saveWorkout({ ...first, name: 'Renamed' });
  expect(library().workouts.map((w) => w.name)).toEqual(['Second', 'Renamed']);
  library().deleteWorkout('w2');
  expect(library().workouts.map((w) => w.id)).toEqual(['w1']);
  expect(library().deletedIds).toEqual(['w2']);
});

test('sets aside entries it cannot read', () => {
  const newer = { ...first, version: 2 };
  expect(sortStoredWorkouts([first, newer, null])).toEqual({
    workouts: [first],
    unreadable: [newer, null],
  });
});

test('keeps unreadable entries in storage after a save', async () => {
  const newer = { ...first, id: 'future', version: 2 };
  mockMemory.set(KEY, JSON.stringify({ state: { workouts: [first, newer] }, version: 0 }));
  await useWorkoutLibraryStore.persist.rehydrate();
  await Promise.resolve();
  expect(library()).toMatchObject({ workouts: [first], unreadable: [newer], hydrated: true });
  library().saveWorkout(second);
  await Promise.resolve();
  const stored = JSON.parse(mockMemory.get(KEY)!).state;
  expect(stored).toEqual({ workouts: [second, first], unreadable: [newer], deletedIds: [], aiById: {} });
});
