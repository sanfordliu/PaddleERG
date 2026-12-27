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
import { acknowledgeSafety, isSafetyAcknowledged, PARQ_URL, SAFETY_STORAGE_KEY } from '../safety';
import { useSafetyGate } from '../gate';

beforeEach(() => {
  mockMemory.clear();
  useAccountStore.setState({ live: false, checked: true });
  useSafetyGate.setState({ visible: false, pending: null });
});

test('the safety notice is required until it is acknowledged', async () => {
  expect(await isSafetyAcknowledged()).toBe(false);
  await acknowledgeSafety();
  expect(mockMemory.get(SAFETY_STORAGE_KEY)).toBe('1');
  expect(await isSafetyAcknowledged()).toBe(true);
  expect(PARQ_URL).toBe('https://eparmedx.com/print-versions-of-par-q/');
});

test('starting waits for the safety notice the first time', async () => {
  let started = 0;
  await useSafetyGate.getState().requestStart(() => {
    started += 1;
  });
  expect(started).toBe(0);
  expect(useSafetyGate.getState().visible).toBe(true);
  await useSafetyGate.getState().confirm();
  expect(started).toBe(1);
  await useSafetyGate.getState().requestStart(() => {
    started += 1;
  });
  expect(started).toBe(2);
});
