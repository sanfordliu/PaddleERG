import { randomBytes } from 'crypto';

/** In-memory one-time handoff map with a TTL. Used after OAuth redirects. */
export function createOneTimeSessions<T>(ttlMs: number) {
  const sessions = new Map<string, { value: T; expiresAt: number }>();

  function prune(): void {
    const now = Date.now();
    for (const [id, entry] of sessions) {
      if (entry.expiresAt <= now) sessions.delete(id);
    }
  }

  return {
    create(value: T): string {
      prune();
      const sid = randomBytes(24).toString('hex');
      sessions.set(sid, { value, expiresAt: Date.now() + ttlMs });
      return sid;
    },
    take(sid: string): T | null {
      prune();
      const entry = sessions.get(sid);
      if (!entry) return null;
      sessions.delete(sid);
      if (entry.expiresAt <= Date.now()) return null;
      return entry.value;
    },
  };
}
