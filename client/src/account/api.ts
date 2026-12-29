import type {
  AccountWorkout,
  AccountWorkoutWithDetail,
  SampleChunk,
  UploadStatus,
  WorkoutUpload,
} from '@/src/account/types';
import type {
  BaselineFeedback,
  BaselineSport,
  BaselineView,
  TrainingFeedback,
} from '@paddleerg/shared';
import { clearCoachingCache, rememberCoaching } from '@/src/account/coachingCache';
import type { PlanState } from '@/src/account/plan';
import { AuthApiError, fetchAuthMe } from '@/src/auth/api';
import { currentUserId, ensureWebSessionFresh, useAuthStore } from '@/src/store/authStore';
import { apiUrl } from '@/src/strava/config';
import { Platform } from 'react-native';

export type AccountErrorKind =
  | 'offline'
  | 'signin'
  | 'retry'
  | 'restart'
  | 'not-found'
  | 'off'
  | 'rejected';

export class AccountRequestError extends Error {
  constructor(
    readonly kind: AccountErrorKind,
    message: string,
    readonly waitMs: number | null = null
  ) {
    super(message);
    this.name = 'AccountRequestError';
  }
}

const TIMEOUT_MS = 30_000;
const DEFAULT_WAIT_MS = 20_000;
const isWebClient = () => Platform.OS === 'web';

const signInError = () => new AccountRequestError('signin', 'Sign in to continue.');

interface Reply {
  status: number;
  ok: boolean;
  headers: Headers;
  body: unknown;
}

export interface JsonDocument<T = unknown> {
  version: number;
  updatedAt: number;
  data: T;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function send(path: string, init: RequestInit = {}, timeoutMs = TIMEOUT_MS): Promise<Reply> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl(path), {
      ...init,
      credentials: isWebClient() ? 'include' : init.credentials,
      signal: abort.signal,
    });
    const { status, ok, headers } = res;
    return { status, ok, headers, body: parseJson(await res.text()) };
  } catch {
    throw new AccountRequestError('offline', 'Could not reach the server.');
  } finally {
    clearTimeout(timer);
  }
}

function kindOf(status: number, code: unknown): AccountErrorKind {
  if (status === 401) return 'signin';
  if (code === 'storage_unconfigured') return 'off';
  if (code === 'stale_upload' || code === 'missing_samples') return 'restart';
  if (code === 'document_conflict') return 'retry';
  if (status === 404) return 'not-found';
  if (status === 429 || status >= 500) return 'retry';
  return 'rejected';
}

function toError(res: Reply): AccountRequestError {
  const body = (res.body ?? {}) as { error?: unknown; code?: unknown };
  const message =
    typeof body.error === 'string' ? `${body.error}.`.replace(/\.+$/, '.') : 'Something went wrong.';
  const retryAfter = Number(res.headers.get('Retry-After'));
  const waitMs = res.status === 429 ? retryAfter * 1000 || DEFAULT_WAIT_MS : null;
  return new AccountRequestError(kindOf(res.status, body.code), message, waitMs);
}

async function tokenFor(userId: string, force: boolean): Promise<string> {
  let token: string | null;
  try {
    token = await useAuthStore.getState().accessTokenFor(userId, force);
  } catch (e) {
    throw e instanceof AuthApiError
      ? new AccountRequestError('retry', 'Could not refresh your sign-in.')
      : new AccountRequestError('offline', 'Could not reach the server.');
  }
  if (!token) throw signInError();
  return token;
}

async function ensureWebUser(userId: string): Promise<void> {
  await ensureWebSessionFresh();
  const me = await fetchAuthMe();
  if (!me || me.userId !== userId) throw signInError();
}

async function request<T>(
  userId: string,
  path: string,
  method = 'GET',
  body?: unknown,
  timeoutMs = TIMEOUT_MS
): Promise<T> {
  if (isWebClient() && currentUserId() !== userId) throw signInError();
  for (const force of [false, true]) {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (isWebClient()) await ensureWebUser(userId);
    else headers.Authorization = `Bearer ${await tokenFor(userId, force)}`;

    const res = await send(
      `/api${path}`,
      {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      timeoutMs
    );
    if (!isWebClient() && res.status === 401 && !force) continue;
    if (!res.ok) throw toError(res);
    if (res.status === 204) return undefined as T;
    if (res.body === undefined) throw new AccountRequestError('retry', 'The reply was not valid.');
    return res.body as T;
  }
  throw signInError();
}

export async function fetchStorageLive(): Promise<boolean> {
  const res = await send('/api/config');
  if (res.status >= 500) throw toError(res);
  return res.ok && (res.body as { storage?: unknown } | undefined)?.storage === true;
}

export type BaselineAction =
  | { action: 'confirm'; workoutId: string; feedback?: BaselineFeedback }
  | { action: 'dismiss'; workoutId: string }
  | {
      action: 'undo' | 'accept-adjustment' | 'decline-adjustment';
      sport: BaselineSport;
    }
  | {
      action: 'feedback';
      workoutId: string;
      feedback: TrainingFeedback | null;
    };

const workoutPath = (id: string) => `/workouts/${encodeURIComponent(id)}`;
let coachingSequence = 0;
let appliedGoal = 0;
let appliedPlan = 0;
let appliedBaseline = 0;

function rememberGoal(userId: string, seq: number, goal: string | null) {
  if (seq < appliedGoal) return;
  appliedGoal = seq;
  rememberCoaching(userId, { goal });
}

function rememberPlan(userId: string, seq: number, plan: import('@/src/account/plan').PlanState | null) {
  if (seq < appliedPlan) return;
  appliedPlan = seq;
  rememberCoaching(userId, { plan, activePlanId: plan?.id ?? null });
}

export const accountApi = {
  start: (userId: string, id: string, upload: WorkoutUpload) =>
    request<UploadStatus>(userId, workoutPath(id), 'PUT', upload),
  putSamples: (userId: string, id: string, index: number, uploadId: string, samples: SampleChunk) =>
    request<unknown>(userId, `${workoutPath(id)}/samples/${index}`, 'PUT', { uploadId, samples }),
  complete: (userId: string, id: string, uploadId: string) =>
    request<unknown>(userId, `${workoutPath(id)}/complete`, 'POST', { uploadId }),
  list: (userId: string, cursor: string | null, limit = 25) =>
    request<{ workouts: AccountWorkout[]; cursor: string | null }>(
      userId,
      `/workouts?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
    ),
  get: (userId: string, id: string) => request<AccountWorkoutWithDetail>(userId, workoutPath(id)),
  remove: (userId: string, id: string) => request<void>(userId, workoutPath(id), 'DELETE'),

  getSettings: (userId: string) => request<JsonDocument | null>(userId, '/settings'),
  putSettings: (userId: string, body: Record<string, unknown>) =>
    request<{ version: number; updatedAt: number }>(userId, '/settings', 'PUT', body),

  getProfile: (userId: string) => request<JsonDocument | null>(userId, '/profile'),
  putProfile: (userId: string, body: Record<string, unknown>) =>
    request<{ version: number; updatedAt: number }>(userId, '/profile', 'PUT', body),

  getLayout: (userId: string) => request<JsonDocument | null>(userId, '/layout'),
  putLayout: (userId: string, body: Record<string, unknown>) =>
    request<{ version: number; updatedAt: number }>(userId, '/layout', 'PUT', body),

  getTraining: (userId: string) => request<JsonDocument | null>(userId, '/training'),
  putTraining: (userId: string, body: Record<string, unknown>) =>
    request<{ version: number; updatedAt: number }>(userId, '/training', 'PUT', body),

  listBandChanges: (userId: string) =>
    request<{
      changes: {
        kind: string;
        at: number;
        version: number;
        updatedAt: number;
      }[];
    }>(userId, '/training/band-changes'),
  putBandChange: (userId: string, body: Record<string, unknown>) =>
    request<{ version: number; updatedAt: number }>(userId, '/training/band-changes', 'POST', body),

  listLibrary: (userId: string) =>
    request<{
      workouts: {
        id: string;
        version: number;
        updatedAt: number;
        workout: unknown;
        ai?: unknown;
      }[];
    }>(userId, '/library'),

  putLibrary: (userId: string, id: string, body: Record<string, unknown>) =>
    request<{ version: number; updatedAt: number }>(userId, `/library/${encodeURIComponent(id)}`, 'PUT', body),

  removeLibrary: (userId: string, id: string) =>
    request<void>(userId, `/library/${encodeURIComponent(id)}`, 'DELETE'),

  getAi: (userId: string) =>
    request<{
      available: boolean;
      consent: boolean;
      usage: {
        dayCalls: number;
        dayLimit: number;
        monthMicros: number;
        monthLimitMicros: number;
        dayResetsOn: string;
        monthResetsOn: string;
      };
    }>(userId, '/ai'),
  putAiConsent: (userId: string, enabled: boolean) =>
    request<{ consent: boolean }>(userId, '/ai/consent', 'PUT', { enabled }),
  deleteAi: async (userId: string) => {
    await request<void>(userId, '/ai', 'DELETE');
    appliedGoal = appliedPlan = ++coachingSequence;
    if (currentUserId() === userId) clearCoachingCache();
  },

  getGoals: async (userId: string) => {
    const seq = ++coachingSequence;
    const result = await request<import('@/src/account/goals').GoalsState>(userId, '/goals');
    rememberGoal(userId, seq, result.text ?? null);
    return result;
  },
  putGoals: async (userId: string, body: { text: string; version: number | null }) => {
    const result = await request<{
      text: string | null;
      version: number;
      updatedAt: number;
    }>(userId, '/goals', 'PUT', body);
    rememberGoal(userId, ++coachingSequence, result.text ?? null);
    return result;
  },
  getSafety: (userId: string) => request<{ acknowledged: boolean }>(userId, '/safety'),
  putSafety: (userId: string) =>
    request<{ acknowledged: boolean }>(userId, '/safety', 'PUT', { acknowledged: true }),
  chat: (
    userId: string,
    body: {
      intent: 'goal' | 'workout' | 'plan';
      messages: { role: 'user' | 'assistant'; text: string }[];
      planMode?: 'new' | 'edit';
      planId?: string;
    }
  ) =>
    request<{
      text: string;
      savedWorkoutIds: string[];
      question: {
        prompt: string;
        choices: string[];
        allowFreeform: boolean;
      } | null;
      proposedPlan: import('@/src/account/plan').PlanState | null;
      proposedWorkout: import('@/src/account/proposedWorkout').ProposedWorkout | null;
    }>(userId, '/ai/chat', 'POST', body, 60_000),
  saveProposedWorkout: (userId: string) =>
    request<{
      id: string;
      workout: import('@paddleerg/shared').StructuredWorkout;
    }>(userId, '/ai/workouts/save', 'POST', {}),
  getBaseline: async (userId: string) => {
    const seq = ++coachingSequence;
    const result = await request<BaselineView>(userId, '/baseline');
    if (
      !result ||
      typeof result !== 'object' ||
      !result.baselines ||
      !Array.isArray(result.pending)
    ) {
      throw new Error('Could not load your baseline.');
    }
    if (seq >= appliedBaseline) {
      appliedBaseline = seq;
      rememberCoaching(userId, { baseline: result });
    }
    return result;
  },
  changeBaseline: async (userId: string, body: BaselineAction) => {
    const result = await request<BaselineView>(userId, '/baseline', 'POST', body);
    appliedBaseline = ++coachingSequence;
    rememberCoaching(userId, { baseline: result });
    return result;
  },
  changePlanBaseline: async (
    userId: string,
    action: 'skip' | 'gentle' | 'standard' | 'retest',
    proposed = false
  ) => {
    const result = await request<{ plan: PlanState }>(userId, '/plan/baseline', 'POST', {
      action,
      proposed,
    });
    if (!proposed) rememberPlan(userId, ++coachingSequence, result.plan);
    return result;
  },
  listPlans: (userId: string) =>
    request<{
      activeId: string | null;
      plans: {
        id: string;
        goal: string;
        trainingPlan?: string;
        weeks: number | null;
        daysPerWeek: number | null;
        nextIndex: number;
        sessionCount: number;
        accepted: boolean;
        active: boolean;
        updatedAt: number;
      }[];
    }>(userId, '/plans'),
  getSavedPlan: (userId: string, id: string) =>
    request<{ plan: import('@/src/account/plan').PlanState }>(userId, `/plans/${encodeURIComponent(id)}`),
  activatePlan: async (userId: string, id: string) => {
    const result = await request<{ plan: import('@/src/account/plan').PlanState }>(
      userId,
      `/plans/${encodeURIComponent(id)}/activate`,
      'POST',
      {}
    );
    const seq = ++coachingSequence;
    rememberPlan(userId, seq, result.plan ?? null);
    if (result.plan) rememberGoal(userId, seq, result.plan.goal);
    return result;
  },
  deletePlan: async (userId: string, id: string) => {
    const result = await request<{
      activeId: string | null;
      plans: { id: string }[];
    }>(userId, `/plans/${encodeURIComponent(id)}`, 'DELETE');
    if (!result.activeId) {
      const seq = ++coachingSequence;
      rememberPlan(userId, seq, null);
      rememberGoal(userId, seq, null);
    }
    return result;
  },
  getPlan: async (userId: string) => {
    const seq = ++coachingSequence;
    const result = await request<{
      plan: import('@/src/account/plan').PlanState | null;
    }>(userId, '/plan');
    rememberPlan(userId, seq, result.plan ?? null);
    return result;
  },
  acceptPlan: async (userId: string) => {
    const result = await request<{
      plan: import('@/src/account/plan').PlanState;
    }>(userId, '/plan/accept', 'POST', {});
    const active = await request<{
      plan: import('@/src/account/plan').PlanState | null;
    }>(userId, '/plan');
    const seq = ++coachingSequence;
    rememberPlan(userId, seq, active.plan ?? null);
    if (active.plan) rememberGoal(userId, seq, active.plan.goal);
    return result;
  },
  advancePlan: async (userId: string, sessionId: string) => {
    const result = await request<{
      plan: import('@/src/account/plan').PlanState;
    }>(userId, '/plan/advance', 'POST', { sessionId });
    rememberPlan(userId, ++coachingSequence, result.plan);
    return result;
  },
  chooseTodayWorkout: (
    userId: string,
    body: {
      feeling: import('@paddleerg/shared').Feeling;
      otherTraining: import('@paddleerg/shared').OtherTraining;
      workoutIds: string[];
    }
  ) =>
    request<{
      restOnly: boolean;
      medicalHelp: boolean;
      workout: import('@paddleerg/shared').StructuredWorkout | null;
      label: import('@paddleerg/shared').TodayLabel | null;
      reason: string | null;
      source: 'ai' | 'code' | 'built-in' | 'rest';
      fallback: boolean;
      notice: string | null;
      shortlist: {
        label: import('@paddleerg/shared').TodayLabel;
        workout: import('@paddleerg/shared').StructuredWorkout;
        reason: string;
      }[];
    }>(userId, '/ai/workouts/today', 'POST', body, 15_000),

  getMcp: (userId: string) =>
    request<{
      enabled: boolean;
      hasToken: boolean;
      canRevealToken?: boolean;
      createdAt: number | null;
      path: string;
    }>(userId, '/mcp'),
  putMcp: (userId: string, enabled: boolean) =>
    request<{
      enabled: boolean;
      hasToken: boolean;
      canRevealToken?: boolean;
      createdAt: number | null;
      path: string;
    }>(userId, '/mcp', 'PUT', {
      enabled,
    }),
  revealMcpToken: (userId: string) =>
    request<{ token: string }>(userId, '/mcp/token/reveal', 'POST', {}),
  createMcpToken: (userId: string) =>
    request<{ token: string; enabled: boolean; hasToken: boolean; createdAt: number | null; path: string }>(
      userId,
      '/mcp/token',
      'POST'
    ),
  revokeMcpToken: (userId: string) =>
    request<{
      enabled: boolean;
      hasToken: boolean;
      createdAt: number | null;
      path: string;
    }>(userId, '/mcp/token', 'DELETE'),

  getStrava: (userId: string) =>
    request<{ connected: boolean; athleteId: number | null }>(userId, '/strava'),
  clearStrava: (userId: string) => request<void>(userId, '/strava', 'DELETE'),

  uploadStrava: (userId: string, body: { tcx: string; name?: string }) =>
    request<{ id: number; status: string; activity_id: number | null }>(
      userId,
      '/strava/upload',
      'POST',
      body
    ),
};