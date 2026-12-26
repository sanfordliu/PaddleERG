import type { NextFunction, Request, Response } from 'express';
import { assertBrowserOrigin, OriginRejected } from './origins';

const MUTATIONS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Blocks cross-origin forged browser writes when CORS is pinned. Native clients omit Origin. */
export function guardBrowserMutations(req: Request, res: Response, next: NextFunction): void {
  if (!MUTATIONS.has(req.method)) {
    next();
    return;
  }
  try {
    assertBrowserOrigin(req);
    next();
  } catch (e) {
    if (e instanceof OriginRejected) {
      res.status(403).json({ error: e.message, code: 'origin_rejected' });
      return;
    }
    next(e);
  }
}