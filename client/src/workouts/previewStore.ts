import { create } from 'zustand';
import type { AiWorkoutDraft, StructuredWorkout } from '@paddleerg/shared';

export interface WorkoutPreview {
  workout: StructuredWorkout;
  draft: AiWorkoutDraft | null;
  why: string | null;
  source: 'ai' | 'built-in';
  heartRateGuidance: string | null;
  effortLabels: string[];
  thresholdPaceSecondsPer500m: number | null;
}

interface PreviewState {
  preview: WorkoutPreview | null;
  setPreview: (preview: WorkoutPreview | null) => void;
}

export const useWorkoutPreviewStore = create<PreviewState>((set) => ({
  preview: null,
  setPreview: (preview) => set({ preview }),
}));
