import type { Request } from 'express';
import { getCorsOrigins } from '../strava/config';

const SAFE_SITE = new Set(['same-origin', 'same-site', 'none']);

/** Allowed browser origins when CORS is not wildcard. */
export function allowedOrigins(): string[] | null {
  const origins = getCorsOrigins();
  return origins === true ? null : origins;
}

function requestOrigin(req: Request): string | null {
  const origin = req.get('origin');
  if (origin) return origin;
  const referer = req.get('referer');
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

/** Rejects cross-site forged browser posts when origins are pinned. Server-to-server calls omit Origin. */
export function assertBrowserOrigin(req: Request): void {
  const allowed = allowedOrigins();
  if (!allowed) return;

  const site = req.get('sec-fetch-site');
  if (site && !SAFE_SITE.has(site)) {
    throw new OriginRejected('Cross-site request blocked');
  }

  const origin = requestOrigin(req);
  if (origin && !allowed.includes(origin)) {
    throw new OriginRejected('Origin not allowed');
  }
}

export class OriginRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OriginRejected';
  }
}