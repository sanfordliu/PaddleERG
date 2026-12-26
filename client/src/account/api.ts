import type {
  AccountWorkout,
  AccountWorkoutWithDetail,
  SampleChunk,
  UploadStatus,
  WorkoutUpload,
} from '@/src/account/types';
import { AuthApiError } from '@/src/auth/api';
import { useAuthStore } from '@/src/store/authStore';
import { apiUrl } from '@/src/strava/config';

export type AccountErrorKind =
  /** The server could not be reached. */
  | 'offline'
  /** The user is signed out, or someone else is signed in. */
  | 'signin'
  /** Busy or temporarily broken. The same request can work later. */
  | 'retry'
  /** The upload was replaced or is incomplete, so it must start again. */
  | 'restart'
  | 'not-found'
  /** Account storage is not set up on this server. */
  | 'off'
  /** Sending the same request again will not help. */
  | 'rejected';

export class AccountRequestError extends Error {
  constructor(
    readonly kind: AccountErrorKind,
    message: string,
    /** How long the server asked us to wait. Only set when there were too many requests. */
    readonly waitMs: number | null = null
  ) {
    super(message);
    this.name = 'AccountRequestError';
  }
}

const TIMEOUT_MS = 30_000;
/** Used when a browser hides the Retry-After header from another origin. */
const DEFAULT_WAIT_MS = 20_000;

const signInError = () => new AccountRequestError('signin', 'Sign in to continue.');

interface Reply {
  status: number;
  ok: boolean;
  headers: Headers;
  /** Undefined when it is not JSON. */
  body: unknown;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The time limit covers the body too. A stalled one would hold up every other upload. */
async function send(path: string, init: RequestInit = {}): Promise<Reply> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(apiUrl(path), { ...init, signal: abort.signal });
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

/** Sends a request as one user. It is refused when anyone else, or nobody, is signed in. */
async function request<T>(userId: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  for (const force of [false, true]) {
    const token = await tokenFor(userId, force);
    const res = await send(`/api${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401 && !force) continue;
    if (!res.ok) throw toError(res);
    if (res.status === 204) return undefined as T;
    if (res.body === undefined) throw new AccountRequestError('retry', 'The reply was not valid.');
    return res.body as T;
  }
  throw signInError();
}

/** Whether this server has account storage. Throws when it cannot be reached. */
export async function fetchStorageLive(): Promise<boolean> {
  const res = await send('/api/config');
  // A server from before account storage answers with the app's page or a 404.
  if (res.status >= 500) throw toError(res);
  return res.ok && (res.body as { storage?: unknown } | undefined)?.storage === true;
}

const workoutPath = (id: string) => `/workouts/${encodeURIComponent(id)}`;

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
};
