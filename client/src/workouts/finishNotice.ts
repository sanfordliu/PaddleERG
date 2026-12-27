import { create } from 'zustand';

interface FinishNoticeState {
  text: string | null;
  setText: (text: string | null) => void;
}

export const useFinishNotice = create<FinishNoticeState>((set) => ({
  text: null,
  setText: (text) => set({ text }),
}));

export function setFinishNotice(text: string): void {
  useFinishNotice.getState().setText(text);
}
