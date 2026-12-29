import { samplesUpload, workoutUpload } from './serverSchema';

interface Stored {
  upload: { summary: { startedAt: number }; sampleCount: number };
  uploadId: string;
  chunks: Map<number, number>;
  complete: boolean;
}

interface JsonDoc {
  version: number;
  updatedAt: number;
  data: unknown;
}

const PER_CHUNK = 600;

/** The account API in memory, with the real server's checks on what is sent. */
export function createFakeServer() {
  let uploads = 0;
  const users = new Map<string, Map<string, Stored>>();
  const docs = new Map<string, Map<string, JsonDoc>>();
  const library = new Map<string, Map<string, JsonDoc>>();
  const server = {
    storage: true as boolean,
    offline: false,
    intercept: null as ((method: string, path: string) => [number, object | null] | 'drop' | null) | null,
    requests: [] as { user: string | null; method: string; path: string }[],
    workouts: (user: string) =>
      [...(users.get(user) ?? new Map<string, Stored>())].filter(([, w]) => w.complete),
    fetch,
  };

  function docStore(user: string) {
    const existing = docs.get(user);
    if (existing) return existing;
    const created = new Map<string, JsonDoc>();
    docs.set(user, created);
    return created;
  }

  function answer(user: string, method: string, path: string, body: any): [number, object?] {
    const mine = users.get(user) ?? new Map<string, Stored>();
    users.set(user, mine);
    if (path.startsWith('?')) {
      const workouts = server
        .workouts(user)
        .map(([id, w]) => ({ id, ...w.upload, savedAt: 1, sampleChunks: w.chunks.size }))
        .sort((a, b) => b.summary.startedAt - a.summary.startedAt);
      return [200, { workouts, cursor: null }];
    }
    const [id, part, index] = path.slice(1).split('/');
    const known = mine.get(id);
    if (method === 'PUT' && !part) {
      if (known?.complete) return [200, { status: 'complete' }];
      const upload = workoutUpload.parse(body);
      const item = known ?? { upload, uploadId: `00000000-0000-4000-8000-${String(++uploads).padStart(12, '0')}`, chunks: new Map(), complete: false };
      mine.set(id, item);
      const all = Array.from({ length: Math.ceil(upload.sampleCount / PER_CHUNK) }, (_, i) => i);
      const missingChunks = all.filter((i) => !item.chunks.has(i));
      return [200, { status: 'pending', uploadId: item.uploadId, samplesPerChunk: PER_CHUNK, missingChunks }];
    }
    if (method === 'DELETE') {
      mine.delete(id);
      return [204];
    }
    if (!known) return [404, { error: 'Not found', code: 'not_found' }];
    if (method === 'GET') {
      return known.complete ? [200, { id, ...known.upload }] : [404, { error: 'Not found', code: 'not_found' }];
    }
    if (body.uploadId !== known.uploadId) return [409, { error: 'Replaced', code: 'stale_upload' }];
    if (part === 'samples') {
      known.chunks.set(Number(index), samplesUpload.parse(body).samples.t.length);
      return [200, {}];
    }
    const count = [...known.chunks.values()].reduce((sum, n) => sum + n, 0);
    if (count !== known.upload.sampleCount) return [409, { error: 'Missing', code: 'missing_samples' }];
    known.complete = true;
    return [200, {}];
  }

  function answerDocument(
    user: string,
    method: string,
    key: string,
    body: { version?: number | null; [k: string]: unknown } | null
  ): [number, object?] {
    const store = docStore(user);
    if (method === 'GET') {
      const item = store.get(key);
      return [200, item ?? (null as unknown as object)];
    }
    if (method === 'DELETE') {
      store.delete(key);
      return [204];
    }
    const expected = body?.version ?? null;
    const current = store.get(key);
    if (expected != null && current && current.version !== expected) {
      return [409, { error: 'conflict', code: 'document_conflict' }];
    }
    const next = {
      version: (current?.version ?? 0) + 1,
      updatedAt: Date.now(),
      data: body && key === 'settings'
        ? {
            ...(current?.data && typeof current.data === 'object' ? (current.data as Record<string, unknown>) : {}),
            ...(body.shareOnSave !== undefined ? { shareOnSave: body.shareOnSave } : {}),
            ...(body.stravaSportType !== undefined ? { stravaSportType: body.stravaSportType } : {}),
            ...(body.coachingAiDisclaimerAccepted !== undefined
              ? { coachingAiDisclaimerAccepted: body.coachingAiDisclaimerAccepted }
              : {}),
          }
        : body && key === 'profile' ? { profile: body.profile, bands: body.bands, hrZones: body.hrZones }
        : body && key === 'layout' ? { tileIds: body.tileIds }
        : body && key === 'training' ? body
        : body?.workout ?? body,
    };
    store.set(key, next);
    return [200, { version: next.version, updatedAt: next.updatedAt }];
  }

  function answerLibrary(
    user: string,
    method: string,
    pathname: string,
    body: { version?: number | null; workout?: unknown; ai?: unknown } | null
  ): [number, object?] {
    const store = library.get(user) ?? new Map<string, JsonDoc>();
    library.set(user, store);
    if (pathname === '/api/library') {
      return [
        200,
        {
          workouts: [...store].map(([id, item]) => {
            const stored = item.data as { workout?: unknown; ai?: unknown } | null;
            const wrapped = Boolean(stored && typeof stored === 'object' && stored.workout && stored.ai);
            return {
              id,
              version: item.version,
              updatedAt: item.updatedAt,
              workout: wrapped ? stored!.workout : item.data,
              ai: wrapped ? stored!.ai : null,
            };
          }),
        },
      ];
    }
    const id = decodeURIComponent(pathname.slice('/api/library/'.length));
    if (method === 'DELETE') {
      store.delete(id);
      return [204];
    }
    const current = store.get(id);
    const expected = body?.version ?? null;
    if (expected != null && current && current.version !== expected) {
      return [409, { error: 'conflict', code: 'document_conflict' }];
    }
    const next = {
      version: (current?.version ?? 0) + 1,
      updatedAt: Date.now(),
      data: body?.ai ? { workout: body.workout ?? null, ai: body.ai } : (body?.workout ?? null),
    };
    store.set(id, next);
    return [200, { version: next.version, updatedAt: next.updatedAt }];
  }

  async function fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const { pathname, search } = new URL(url, 'http://localhost');
    const method = init.method ?? 'GET';
    const token = new Headers(init.headers).get('Authorization');
    const user = token?.replace('Bearer token-', '') ?? null;
    server.requests.push({ user, method, path: pathname + search });
    if (server.offline) throw new TypeError('Failed to fetch');
    const special = server.intercept?.(method, pathname);
    if (special === 'drop') throw new TypeError('Failed to fetch');
    let reply: [number, (object | null)?];
    if (special) reply = special;
    else if (pathname === '/api/config') reply = [200, { storage: server.storage, ai: false }];
    else if (pathname === '/auth/me') reply = user ? [200, { user: { userId: user, email: null } }] : [401, { error: 'Sign in', code: 'unauthorized' }];
    else if (pathname === '/api/settings') reply = user ? answerDocument(user, method, 'settings', init.body ? JSON.parse(String(init.body)) : null) : [401, { error: 'Sign in', code: 'unauthorized' }];
    else if (pathname === '/api/profile') reply = user ? answerDocument(user, method, 'profile', init.body ? JSON.parse(String(init.body)) : null) : [401, { error: 'Sign in', code: 'unauthorized' }];
    else if (pathname === '/api/layout') reply = user ? answerDocument(user, method, 'layout', init.body ? JSON.parse(String(init.body)) : null) : [401, { error: 'Sign in', code: 'unauthorized' }];
    else if (pathname === '/api/training') reply = user ? answerDocument(user, method, 'training', init.body ? JSON.parse(String(init.body)) : null) : [401, { error: 'Sign in', code: 'unauthorized' }];
    else if (pathname === '/api/library' || pathname.startsWith('/api/library/')) {
      reply = user ? answerLibrary(user, method, pathname, init.body ? JSON.parse(String(init.body)) : null) : [401, { error: 'Sign in', code: 'unauthorized' }];
    }
    else if (
      pathname === '/api/goals' ||
      pathname === '/api/ai/chat' ||
      pathname === '/api/ai/workouts/today' ||
      pathname === '/api/ai/workouts/save' ||
      pathname === '/api/safety' ||
      pathname === '/api/plan' ||
      pathname === '/api/plans' ||
      pathname.startsWith('/api/plans/') ||
      pathname === '/api/plan/accept' ||
      pathname === '/api/plan/advance'
    ) {
      reply = user
        ? pathname === '/api/goals' && method === 'GET'
          ? [200, { text: null, textVersion: null, textUpdatedAt: null, ai: { available: false, consent: false } }]
          : pathname === '/api/safety'
            ? [200, { acknowledged: method === 'PUT' }]
            : pathname === '/api/plan' && method === 'GET'
              ? [200, { plan: null }]
              : pathname === '/api/plans' && method === 'GET'
                ? [200, { activeId: null, plans: [] }]
              : pathname.startsWith('/api/plans/')
                ? [404, { error: 'There is no saved plan', code: 'not_found' }]
              : pathname.startsWith('/api/plan')
                ? [404, { error: 'There is no plan to accept', code: 'not_found' }]
                : [503, { error: 'AI is switched off', code: 'ai_off' }]
        : [401, { error: 'Sign in', code: 'unauthorized' }];
    }
    else if (pathname === '/api/mcp' || pathname === '/api/mcp/token') {
      reply = user
        ? pathname === '/api/mcp/token' && method === 'POST'
          ? [200, { token: 'pemcp_test', enabled: true, hasToken: true, createdAt: 1, path: '/mcp' }]
          : [200, { enabled: false, hasToken: false, createdAt: null, path: '/mcp' }]
        : [401, { error: 'Sign in', code: 'unauthorized' }];
    }
    else if (pathname === '/api/ai' || pathname === '/api/ai/consent') {
      reply = user
        ? pathname === '/api/ai' && method === 'GET'
          ? [200, { available: false, consent: false, usage: { dayCalls: 0, dayLimit: 30, monthMicros: 0, monthLimitMicros: 1_000_000, dayResetsOn: '2026-12-28', monthResetsOn: '2027-01-01' } }]
          : [503, { error: 'AI is switched off', code: 'ai_off' }]
        : [401, { error: 'Sign in', code: 'unauthorized' }];
    }
    else if (pathname === '/api/strava') reply = user ? (method === 'DELETE' ? [204] : [200, { connected: false, athleteId: null }]) : [401, { error: 'Sign in', code: 'unauthorized' }];
    else if (!pathname.startsWith('/api/workouts')) reply = [200, { configured: true, methods: {} }];
    else if (!user) reply = [401, { error: 'Sign in', code: 'unauthorized' }];
    else {
      const path = pathname.slice('/api/workouts'.length) + search;
      reply = answer(user, method, path, init.body ? JSON.parse(String(init.body)) : null);
    }
    const [status, body] = reply;
    return {
      status,
      ok: status < 400,
      headers: new Headers(),
      text: async () => (body === undefined ? '' : JSON.stringify(body)),
      json: async () => (body === undefined ? null : JSON.parse(JSON.stringify(body))),
    } as Response;
  }

  return server;
}