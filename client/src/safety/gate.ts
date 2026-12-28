import { create } from 'zustand';
import { acknowledgeSafety, isSafetyAcknowledged } from '@/src/safety/safety';

interface SafetyGateState {
  visible: boolean;
  pending: (() => void) | null;
  test: 'standard' | 'beginner' | null;
  requestStart: (start: () => void, test?: 'standard' | 'beginner') => Promise<void>;
  confirm: () => Promise<void>;
  cancel: () => void;
}

/** Holds a start until the athlete has seen the safety notice once. */
export const useSafetyGate = create<SafetyGateState>((set, get) => ({
  visible: false,
  pending: null,
  test: null,
  async requestStart(start, test) {
    if (!test && (await isSafetyAcknowledged())) {
      start();
      return;
    }
    set({ visible: true, pending: start, test: test ?? null });
  },
  async confirm() {
    const start = get().pending;
    await acknowledgeSafety();
    set({ visible: false, pending: null, test: null });
    start?.();
  },
  cancel() {
    set({ visible: false, pending: null, test: null });
  },
}));
