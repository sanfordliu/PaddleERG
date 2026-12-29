import { Platform } from 'react-native';
import {
  REMEMBERED_EMAIL_KEY,
  clearRememberedEmail,
  loadRememberedEmail,
  rememberSignInEmail,
} from '@/src/auth/rememberedEmail';

const mockStored = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockStored.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockStored.set(key, value),
  deleteItemAsync: async (key: string) => void mockStored.delete(key),
}));

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  };
}

describe('remembered sign-in email', () => {
  const { OS } = Platform;
  const original = globalThis.localStorage;

  beforeEach(() => {
    mockStored.clear();
    Object.assign(globalThis, { localStorage: memoryStorage() });
  });

  afterEach(() => {
    Platform.OS = OS;
    Object.assign(globalThis, { localStorage: original });
  });

  test('stores only a valid email on web and ignores tokens', async () => {
    Platform.OS = 'web';
    await rememberSignInEmail('  User@Example.COM ');
    expect(localStorage.getItem(REMEMBERED_EMAIL_KEY)).toBe('user@example.com');
    expect(await loadRememberedEmail()).toBe('user@example.com');
    await rememberSignInEmail('not-an-email');
    expect(await loadRememberedEmail()).toBe('user@example.com');
    localStorage.setItem(REMEMBERED_EMAIL_KEY, 'eyJhbGciOi.token');
    expect(await loadRememberedEmail()).toBeNull();
    await clearRememberedEmail();
    expect(localStorage.getItem(REMEMBERED_EMAIL_KEY)).toBeNull();
  });

  test('uses secure storage on native and clears on sign-out', async () => {
    Platform.OS = 'ios';
    await rememberSignInEmail('a@b.c');
    expect(mockStored.get(REMEMBERED_EMAIL_KEY)).toBe('a@b.c');
    expect(await loadRememberedEmail()).toBe('a@b.c');
    await clearRememberedEmail();
    expect(await loadRememberedEmail()).toBeNull();
  });

  test('returns null when storage throws', async () => {
    Platform.OS = 'web';
    Object.assign(globalThis, {
      localStorage: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
        removeItem: () => {
          throw new Error('blocked');
        },
      },
    });
    expect(await loadRememberedEmail()).toBeNull();
    await rememberSignInEmail('a@b.c');
    await clearRememberedEmail();
  });
});
