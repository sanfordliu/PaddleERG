import { samplesUpload, workoutUpload } from './serverSchema';

interface Stored {
  upload: { summary: { startedAt: number }; sampleCount: number };
  uploadId: string;
  chunks: Map<number, number>;
  complete: boolean;
}

const PER_CHUNK = 600;

/** The account API in memory, with the real server's checks on what is sent. */
export function createFakeServer() {
  let uploads = 0;
  const users = new Map<string, Map<string, Stored>>();
  const server = {
    storage: true as boolean,
    offline: false,
    /** Answers instead of the API when it returns something. */
    intercept: null as ((method: string, path: string) => [number, object] | 'drop' | null) | null,
    requests: [] as { user: string | null; method: string; path: string }[],
    workouts: (user: string) =>
      [...(users.get(user) ?? new Map<string, Stored>())].filter(([, w]) => w.complete),
    fetch,
  };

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

  async function fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const { pathname, search } = new URL(url, 'http://localhost');
    const method = init.method ?? 'GET';
    const token = new Headers(init.headers).get('Authorization');
    const user = token?.replace('Bearer token-', '') ?? null;
    server.requests.push({ user, method, path: pathname + search });
    if (server.offline) throw new TypeError('Failed to fetch');
    const special = server.intercept?.(method, pathname);
    if (special === 'drop') throw new TypeError('Failed to fetch');
    let reply: [number, object?];
    if (special) reply = special;
    else if (pathname === '/api/config') reply = [200, { storage: server.storage }];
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
      json: async () => JSON.parse(JSON.stringify(body)),
    } as Response;
  }

  return server;
}
