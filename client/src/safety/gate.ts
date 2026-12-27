import { create } from 'zustand';
import { acknowledgeSafety, isSafetyAcknowledged } from '@/src/safety/safety';

interface SafetyGateState {
  visible: boolean;
  pending: (() => void) | null;
  requestStart: (start: () => void) => Promise<void>;
  confirm: () => Promise<void>;
  cancel: () => void;
}

/** Holds a start until the athlete has seen the safety notice once. */
export const useSafetyGate = create<SafetyGateState>((set, get) => ({
  visible: false,
  pending: null,
  async requestStart(start) {
    if (await isSafetyAcknowledged()) {
      start();
      return;
    }
    set({ visible: true, pending: start });
  },
  async confirm() {
    const start = get().pending;
    await acknowledgeSafety();
    set({ visible: false, pending: null });
    start?.();
  },
  cancel() {
    set({ visible: false, pending: null });
  },
}));
