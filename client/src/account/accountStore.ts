import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { fetchStorageLive } from '@/src/account/api';

interface AccountState {
  /** Whether workouts are saved to accounts. Remembered, so a load without a connection knows. */
  live: boolean;
  /** True once the server has answered during this visit. */
  checked: boolean;
  /** Users who chose not to add this device's workouts to their account. */
  importDismissedBy: string[];
  check: () => Promise<void>;
  dismissImport: (userId: string) => void;
}

let checking: Promise<void> | null = null;

export const useAccountStore = create<AccountState>()(
  persist(
    (set) => ({
      live: false,
      checked: false,
      importDismissedBy: [],

      /** Leaves the last known answer in place when the server cannot be reached. */
      check() {
        const ask = async () => {
          try {
            set({ live: await fetchStorageLive(), checked: true });
          } catch {
            // Asked again when the app is used or the connection returns.
          } finally {
            checking = null;
          }
        };
        checking ??= ask();
        return checking;
      },
      dismissImport: (userId) =>
        set((s) => ({ importDismissedBy: [...new Set([...s.importDismissedBy, userId])] })),
    }),
    {
      name: 'paddleerg-account',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: ({ live, importDismissedBy }) => ({ live, importDismissedBy }),
    }
  )
);
