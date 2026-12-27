import express from 'express';
import { corsMiddleware } from './http/cors';
import fs from 'fs';
import path from 'path';
import { createMcpRouter } from './mcp/router';
import { createAccountRouter, type AccountRateLimits } from './routes/account';
import { authRouter } from './routes/auth';
import { healthRouter } from './routes/health';
import { stravaRouter } from './routes/strava';

function resolveStaticDir(): string | null {
  const fromEnv = process.env.STATIC_DIR?.trim();
  const candidates = [
    fromEnv,
    path.join(__dirname, '../public'),
    path.join(process.cwd(), 'public'),
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) return dir;
  }
  return null;
}

export function createApp(accountRateLimits?: AccountRateLimits) {
  const app = express();
  // Lightsail's load balancer appends the caller's address, which the rate limits need.
  app.set('trust proxy', 1);
  app.use(corsMiddleware());
  app.use('/api', createAccountRouter(accountRateLimits));
  app.use('/mcp', createMcpRouter());
  app.use(express.json());
  app.use(healthRouter);
  app.use(stravaRouter);
  app.use(authRouter);

  const staticDir = resolveStaticDir();
  if (staticDir) {
    app.use(express.static(staticDir, { index: false }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      // API routes only — do not match SPA paths like /strava-callback.
      if (
        req.path === '/health' ||
        req.path.startsWith('/strava/') ||
        req.path.startsWith('/auth/') ||
        req.path === '/mcp' ||
        req.path.startsWith('/mcp/')
      ) {
        next();
        return;
      }
      res.sendFile(path.join(staticDir, 'index.html'), (err) => {
        if (err) next(err);
      });
    });
  }

  return app;
}
