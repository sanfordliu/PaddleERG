import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { AccountError } from '../account/errors';
import { isStorageConfigured } from '../account/config';
import { guardBrowserMutations } from '../http/browserMutations';
import { handleMcpRpc } from './protocol';
import { userIdForMcpToken } from './tokens';

function sendMcpFailure(error: unknown, res: Response) {
  if (error instanceof AccountError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  res.status(503).json({ error: 'Storage is unavailable. Try again soon', code: 'busy' });
}

/** Public MCP endpoint. Auth is the Settings token, never a query parameter. */
export function createMcpRouter(): Router {
  const router = Router();
  router.use(guardBrowserMutations);
  router.use(express.json({ limit: '32kb' }));
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.all('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!isStorageConfigured()) {
        throw new AccountError(503, 'storage_unconfigured', 'Account storage is not set up');
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        res.status(405).json({ error: 'Use POST for MCP', code: 'invalid_request' });
        return;
      }
      if (req.method !== 'POST') {
        res.status(405).json({ error: 'Use POST for MCP', code: 'invalid_request' });
        return;
      }
      const userId = await userIdForMcpToken(req.get('authorization'));
      const reply = await handleMcpRpc(userId, req.body);
      if (reply.body == null) {
        res.status(reply.status).end();
        return;
      }
      res.status(reply.status).json(reply.body);
    } catch (error) {
      if (res.headersSent) {
        next(error);
        return;
      }
      sendMcpFailure(error, res);
    }
  });

  return router;
}
