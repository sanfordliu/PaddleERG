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

const mockGet = jest.fn();
const mockPut = jest.fn();
jest.mock('@/src/account/api', () => ({
  accountApi: {
    getSafety: (...args: unknown[]) => mockGet(...args),
    putSafety: (...args: unknown[]) => mockPut(...args),
  },
}));
jest.mock('@/src/store/authStore', () => ({
  currentUserId: () => 'ann',
}));

import { useAccountStore } from '@/src/account/accountStore';
import { acknowledgeSafety, isSafetyAcknowledged, SAFETY_STORAGE_KEY } from '../safety';

beforeEach(() => {
  mockMemory.clear();
  mockGet.mockReset();
  mockPut.mockReset();
  useAccountStore.setState({ live: true, checked: true });
});

test('account safety is copied onto the device and later writes are best-effort', async () => {
  mockGet.mockResolvedValue({ acknowledged: true });
  expect(await isSafetyAcknowledged()).toBe(true);
  expect(mockMemory.get(SAFETY_STORAGE_KEY)).toBe('1');

  mockMemory.clear();
  mockGet.mockRejectedValue(new Error('offline'));
  expect(await isSafetyAcknowledged()).toBe(false);

  mockPut.mockRejectedValue(new Error('offline'));
  await acknowledgeSafety();
  expect(mockMemory.get(SAFETY_STORAGE_KEY)).toBe('1');
});
