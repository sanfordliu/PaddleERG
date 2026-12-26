import { useSharePreferenceStore } from '@/src/store/sharePreferenceStore';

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

async function waitForPersist() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('sharePreferenceStore', () => {
  beforeEach(() => {
    mockMemory.clear();
    useSharePreferenceStore.setState({ shareOnSave: false });
  });

  test('defaults Share off and remembers turning it on', async () => {
    expect(useSharePreferenceStore.getState().shareOnSave).toBe(false);

    useSharePreferenceStore.getState().setShareOnSave(true);
    expect(useSharePreferenceStore.getState().shareOnSave).toBe(true);

    await waitForPersist();
    const stored = mockMemory.get('paddleerg-share-on-save');
    expect(stored).toBeTruthy();
    expect(JSON.parse(stored as string).state.shareOnSave).toBe(true);
  });

  test('rehydrates a remembered Share-on setting for later saves', async () => {
    useSharePreferenceStore.setState({ shareOnSave: false });
    mockMemory.set(
      'paddleerg-share-on-save',
      JSON.stringify({ state: { shareOnSave: true }, version: 0 })
    );

    await useSharePreferenceStore.persist.rehydrate();

    expect(useSharePreferenceStore.getState().shareOnSave).toBe(true);
  });

  test('remembers turning Share back off', async () => {
    useSharePreferenceStore.getState().setShareOnSave(true);
    useSharePreferenceStore.getState().setShareOnSave(false);
    expect(useSharePreferenceStore.getState().shareOnSave).toBe(false);

    await waitForPersist();
    const stored = mockMemory.get('paddleerg-share-on-save');
    expect(JSON.parse(stored as string).state.shareOnSave).toBe(false);
  });
});
