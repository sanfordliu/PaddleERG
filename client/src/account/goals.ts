export type GoalSport = 'StandUpPaddling' | 'Rowing' | 'Canoeing' | 'Kayaking';
export type GoalExperience = 'beginner' | 'intermediate' | 'advanced';

export interface GoalDraft {
  goal: string | null;
  targetDate: string | null;
  daysPerWeek: number | null;
  minutesPerSession: number | null;
  experience: GoalExperience | null;
  otherTraining: string | null;
  injuriesOrLimits: string | null;
  likedWorkouts: string | null;
  dislikedWorkouts: string | null;
  sport: GoalSport | null;
}

export interface GoalsReply {
  message: string;
  nextQuestion: { text: string; quickAnswers: string[] } | null;
  goals: GoalDraft;
}

export interface GoalsState {
  confirmed: GoalDraft | null;
  version: number | null;
  updatedAt: number | null;
  text: string | null;
  textVersion: number | null;
  textUpdatedAt: number | null;
  conversation: {
    statement: string;
    answers: string[];
    questionsAsked: number;
    draft: GoalDraft;
    lastReply: GoalsReply | null;
    expiresAt: number;
  } | null;
  ai: { available: boolean; consent: boolean };
}

export const EMPTY_GOALS: GoalDraft = {
  goal: null,
  targetDate: null,
  daysPerWeek: null,
  minutesPerSession: null,
  experience: null,
  otherTraining: null,
  injuriesOrLimits: null,
  likedWorkouts: null,
  dislikedWorkouts: null,
  sport: null,
};

export const GOAL_LABELS: { key: keyof GoalDraft; label: string }[] = [
  { key: 'goal', label: 'Goal' },
  { key: 'targetDate', label: 'Date' },
  { key: 'daysPerWeek', label: 'Days per week' },
  { key: 'minutesPerSession', label: 'Minutes per session' },
  { key: 'experience', label: 'Experience' },
  { key: 'otherTraining', label: 'Other training' },
  { key: 'injuriesOrLimits', label: 'Injuries or limits' },
  { key: 'likedWorkouts', label: 'Workouts you like' },
  { key: 'dislikedWorkouts', label: 'Workouts you dislike' },
  { key: 'sport', label: 'Sport' },
];

const SPORTS: GoalSport[] = ['StandUpPaddling', 'Rowing', 'Canoeing', 'Kayaking'];
const LEVELS: GoalExperience[] = ['beginner', 'intermediate', 'advanced'];

export function goalsReadyToConfirm(draft: GoalDraft): boolean {
  return Boolean(draft.goal && draft.goal.trim());
}

/** Turns form text into the structured fields the account API stores. */
export function normalizeGoals(draft: GoalDraft): GoalDraft {
  const days = draft.daysPerWeek == null ? null : Number(draft.daysPerWeek);
  const minutes = draft.minutesPerSession == null ? null : Number(draft.minutesPerSession);
  const sport = draft.sport && SPORTS.includes(draft.sport) ? draft.sport : null;
  const experience = draft.experience && LEVELS.includes(draft.experience) ? draft.experience : null;
  return {
    ...EMPTY_GOALS,
    ...draft,
    goal: draft.goal?.trim() || null,
    targetDate: draft.targetDate?.trim() || null,
    daysPerWeek: days != null && Number.isInteger(days) && days >= 1 && days <= 7 ? days : null,
    minutesPerSession:
      minutes != null && Number.isInteger(minutes) && minutes >= 5 && minutes <= 180 ? minutes : null,
    experience,
    otherTraining: draft.otherTraining?.trim() || null,
    injuriesOrLimits: draft.injuriesOrLimits?.trim() || null,
    likedWorkouts: draft.likedWorkouts?.trim() || null,
    dislikedWorkouts: draft.dislikedWorkouts?.trim() || null,
    sport,
  };
}

export function displayGoalValue(value: string | number | null): string {
  if (value == null || value === '') return '—';
  return String(value);
}
