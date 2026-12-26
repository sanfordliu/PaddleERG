import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

interface SharePreferenceState {
  /** When true, Save also uploads the workout to Strava. Off by default. */
  shareOnSave: boolean;
  setShareOnSave: (shareOnSave: boolean) => void;
}

export const useSharePreferenceStore = create<SharePreferenceState>()(
  persist(
    (set) => ({
      shareOnSave: false,
      setShareOnSave: (shareOnSave) => set({ shareOnSave }),
    }),
    {
      name: 'paddleerg-share-on-save',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({ shareOnSave: s.shareOnSave }),
      merge: (persisted, current) => {
        const p = persisted as Partial<SharePreferenceState> | undefined;
        return {
          ...current,
          shareOnSave: typeof p?.shareOnSave === 'boolean' ? p.shareOnSave : current.shareOnSave,
        };
      },
    }
  )
);
