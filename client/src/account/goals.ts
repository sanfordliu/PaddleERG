export interface GoalsState {
  text: string | null;
  textVersion: number | null;
  textUpdatedAt: number | null;
  ai: { available: boolean; consent: boolean };
}
