import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { requireUser } from '../account/auth';
import { ACCOUNT_LIMITS, isStorageConfigured } from '../account/config';
import { isAiConfigured } from '../ai/config';
import { putSafety, readGoalsState, readSafety, saveGoalText } from '../ai/goals';
import { goalTextBody, safetyBody } from '../ai/goalsSchema';
import { chatBody, takeChatTurn } from '../ai/chat';
import {
  acceptPlan,
  activatePlan,
  advancePlan,
  changePlanBaseline,
  deleteSavedPlan,
  listSavedPlans,
  readAcceptedPlan,
  readSavedPlan,
} from '../ai/plan';
import {
  changeBaseline,
  forgetBaselineWorkout,
  processBaselineWorkout,
  readBaselineView,
  updateBaselineWorkout,
} from '../ai/baseline';

import { saveProposedWorkout } from '../ai/proposedWorkout';
import { chooseTodayWorkout } from '../ai/today';
import { chooseTodayBody } from '../ai/todaySchema';
import { consentBody } from '../ai/schema';
import { readAiUsage } from '../ai/spend';
import { AccountError } from '../account/errors';
import {
  completeUpload,
  deleteEverything,
  listQuery,
  samplesUpload,
  WORKOUT_ID,
  workoutChanges,
  workoutUpload,
} from '../account/schema';
import {
  bandChangeBody,
  layoutBody,
  libraryWorkoutBody,
  profileBody,
  settingsBody,
  trainingBody,
} from '../account/schema';
import {
  bandChangeKey,
  getAccountStore,
  LAYOUT_KEY,
  libraryKey,
  PROFILE_KEY,
  SETTINGS_KEY,
  TRAINING_KEY,
} from '../account/store';
import { guardBrowserMutations } from '../http/browserMutations';
import { createMcpToken, readMcpPrefs, revealMcpToken, revokeMcpToken, setMcpEnabled } from '../mcp/tokens';

const baselineSport = z.enum(['StandUpPaddling', 'Rowing', 'Canoeing', 'Kayaking']);
const baselineAction = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('confirm'),
    workoutId: z.string().min(1).max(64),
    feedback: z
      .strictObject({
        bestEffort: z.boolean().optional(),
        conversational: z.boolean().optional(),
        conversationalStage: z.number().int().min(-1).max(2).optional(),
      })
      .optional(),
  }),
  z.strictObject({
    action: z.literal('dismiss'),
    workoutId: z.string().min(1).max(64),
  }),
  z.strictObject({ action: z.literal('undo'), sport: baselineSport }),
  z.strictObject({
    action: z.literal('accept-adjustment'),
    sport: baselineSport,
  }),
  z.strictObject({
    action: z.literal('decline-adjustment'),
    sport: baselineSport,
  }),
  z.strictObject({
    action: z.literal('feedback'),
    workoutId: z.string().min(1).max(64),
    feedback: z.enum(['easier', 'expected', 'harder', 'tired']).nullable(),
  }),
]);

export interface AccountRateLimits {
  /** Before sign-in is checked, per address and minute. */
  address: number;
  /** Per user and minute. */
  user: number;
  /** Lists, new uploads, edits and deletes, which use the most of the table's shared capacity, per user and minute. */
  costly: number;
  /** Sample chunks, per user and minute. */
  samples: number;
  /** Exports and full deletes, per user and hour. */
  wholeAccount: number;
}

const DEFAULT_RATE_LIMITS: AccountRateLimits = {
  address: 600,
  user: 300,
  costly: 60,
  samples: 120,
  wholeAccount: 20,
};

const userOf = (res: Response) => res.locals.userId as string;

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new AccountError(400, 'invalid_request', 'The request is not valid', {
    issues: result.error.issues
      .slice(0, 10)
      .map(({ path, message }) => ({ path: path.join('.'), message: message.slice(0, 200) })),
  });
}

function workoutId(req: Request): string {
  const id = String(req.params.id);
  if (!WORKOUT_ID.test(id)) throw new AccountError(400, 'invalid_request', 'Invalid workout ID');
  return id;
}

function chunkIndex(req: Request): number {
  const index = String(req.params.index);
  if (!/^\d{1,4}$/.test(index)) {
    throw new AccountError(400, 'invalid_request', 'Invalid sample chunk');
  }
  return Number(index);
}

const exporting = new Set<string>();

/** Waits until the client has taken what was sent, and gives up on one that stopped reading. */
async function drained(res: Response) {
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      res.off('drain', finish).off('close', finish);
      resolve();
    };
    const timer = setTimeout(() => {
      res.destroy();
      finish();
    }, ACCOUNT_LIMITS.exportStallMs);
    res.once('drain', finish).once('close', finish);
  });
}

async function sendExport(res: Response) {
  const records = getAccountStore().exportAll(userOf(res));
  // Read one record first, so a storage failure is still a normal error reply.
  let next = await records.next();
  res.set({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': 'attachment; filename="paddleerg-data.json"',
  });
  res.write(`{"version":1,"exportedAt":${Date.now()},"records":[`);
  for (let first = true; !next.done && !res.destroyed; first = false) {
    if (!res.write((first ? '' : ',') + JSON.stringify(next.value))) await drained(res);
    next = await records.next();
  }
  await records.return(undefined);
  res.end(']}');
}

/** Never logs messages, bodies, IDs or stack traces: they can hold training data. */
function logFailure(req: Request, error: unknown) {
  const { name, $metadata } = (error ?? {}) as {
    name?: string;
    $metadata?: { httpStatusCode?: number; requestId?: string };
  };
  console.error(
    JSON.stringify({
      event: 'account_api_error',
      method: req.method,
      route: (req.route as { path?: string } | undefined)?.path ?? null,
      error: name ?? 'Unknown',
      awsStatus: $metadata?.httpStatusCode,
      awsRequestId: $metadata?.requestId,
    })
  );
}

function sendFailure(error: unknown, req: Request, res: Response, _next: NextFunction) {
  if (res.headersSent) {
    // Cut an export short instead of letting it look finished.
    logFailure(req, error);
    res.destroy();
    return;
  }
  if (error instanceof AccountError) {
    const { status, code, message, details } = error;
    res.status(status).json({ error: message, code, ...details });
    return;
  }
  const status = (error as { status?: unknown } | null)?.status;
  if (status === 413) {
    res.status(413).json({ error: 'The request is too large', code: 'invalid_request' });
  } else if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(status).json({ error: 'The request could not be read', code: 'invalid_request' });
  } else {
    logFailure(req, error);
    res.status(503).json({ error: 'Storage is unavailable. Try again soon', code: 'busy' });
  }
}

/** Mounted before the app's own JSON parser, so bodies are read only after sign-in is checked. */
export function createAccountRouter(rates: AccountRateLimits = DEFAULT_RATE_LIMITS): Router {
  const router = Router();
  router.use(guardBrowserMutations);
  const limiter = (limit: number, minutes: number, keyGenerator?: (req: Request, res: Response) => string) =>
    rateLimit({
      windowMs: minutes * 60_000,
      limit,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      ...(keyGenerator && { keyGenerator }),
      message: { error: 'Too many requests. Try again soon', code: 'busy' },
    });
  const byUser = (_req: Request, res: Response) => userOf(res);
  const wholeAccount = limiter(rates.wholeAccount, 60, byUser);
  const costly = limiter(rates.costly, 1, byUser);
  const sampleWrites = limiter(rates.samples, 1, byUser);
  const body = (limit: string) => express.json({ limit });

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/config', (_req, res) => {
    res.json({ storage: isStorageConfigured(), ai: isStorageConfigured() && isAiConfigured() });
  });

  router.use((_req, _res, next) => {
    if (isStorageConfigured()) return next();
    throw new AccountError(503, 'storage_unconfigured', 'Account storage is not set up');
  });
  router.use(limiter(rates.address, 1));
  router.use(requireUser);
  router.use(limiter(rates.user, 1, byUser));

  router.get('/account', async (_req, res) => {
    const { samplesPerWorkout, workouts, samples } = ACCOUNT_LIMITS;
    res.json({
      usage: await getAccountStore().usage(userOf(res)),
      limits: { samplesPerWorkout, workouts, samples },
    });
  });

  router.get('/account/export', wholeAccount, async (_req, res) => {
    const userId = userOf(res);
    if (exporting.has(userId) || exporting.size >= ACCOUNT_LIMITS.exports) {
      throw new AccountError(429, 'busy', 'An export is already running. Try again soon');
    }
    exporting.add(userId);
    const deadline = setTimeout(() => res.destroy(), ACCOUNT_LIMITS.exportMs);
    try {
      await sendExport(res);
    } finally {
      clearTimeout(deadline);
      exporting.delete(userId);
    }
  });

  router.delete('/account/data', wholeAccount, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    parse(deleteEverything, req.body);
    const done = await getAccountStore().deleteEverything(userOf(res));
    res.status(done ? 200 : 202).json({ done });
  });

  router.get('/workouts', costly, async (req, res) => {
    const { limit, cursor } = parse(listQuery, req.query);
    res.json(await getAccountStore().listWorkouts(userOf(res), limit, cursor));
  });

  router.put('/workouts/:id', costly, body(ACCOUNT_LIMITS.recordBody), async (req, res) => {
    const id = workoutId(req);
    const upload = parse(workoutUpload, req.body);
    const store = getAccountStore();
    const result = await store.startUpload(userOf(res), id, upload);
    res.json(result);
    store.cleanUpOpenUploads(userOf(res)).catch((e: unknown) => logFailure(req, e));
  });

  router.put(
    '/workouts/:id/samples/:index',
    sampleWrites,
    body(ACCOUNT_LIMITS.samplesBody),
    async (req, res) => {
      const id = workoutId(req);
      const index = chunkIndex(req);
      const { uploadId, samples } = parse(samplesUpload, req.body);
      await getAccountStore().putSamples(userOf(res), id, uploadId, index, samples);
      res.json({ stored: index });
    }
  );

  router.post('/workouts/:id/complete', body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    const id = workoutId(req);
    const { uploadId } = parse(completeUpload, req.body);
    await getAccountStore().completeUpload(userOf(res), id, uploadId);
    try {
      await processBaselineWorkout(userOf(res), id);
    } catch (error) {
      // The workout is saved. Coached workouts are picked up again when the baseline is read.
      logFailure(req, error);
    }
    res.json({ status: 'complete' });
  });

  router.get('/workouts/:id', async (req, res) => {
    res.json(await getAccountStore().getWorkout(userOf(res), workoutId(req)));
  });

  router.get('/workouts/:id/samples/:index', async (req, res) => {
    const samples = await getAccountStore().getSamples(userOf(res), workoutId(req), chunkIndex(req));
    res.json({ samples });
  });

  router.patch('/workouts/:id', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    const id = workoutId(req);
    const changes = parse(workoutChanges, req.body);
    const updated = await getAccountStore().updateWorkout(userOf(res), id, changes);
    await updateBaselineWorkout(userOf(res), id, changes);
    res.json(updated);
  });

  router.delete('/workouts/:id', costly, async (req, res) => {
    const id = workoutId(req);
    await getAccountStore().deleteWorkout(userOf(res), id);
    await forgetBaselineWorkout(userOf(res), id);
    res.status(204).end();
  });

  router.get('/baseline', async (_req, res) => {
    res.json(await readBaselineView(userOf(res)));
  });

  router.post('/baseline', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    const input = parse(baselineAction, req.body);
    res.json(await changeBaseline(userOf(res), input));
  });

  router.get('/settings', async (_req, res) => {
    res.json((await getAccountStore().getJsonDocument(userOf(res), SETTINGS_KEY)) ?? null);
  });
  router.put('/settings', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    const parsed = parse(settingsBody, req.body);
    const version = parsed.version ?? null;
    const userId = userOf(res);
    const current = await getAccountStore().getJsonDocument(userId, SETTINGS_KEY);
    const previous =
      current?.data && typeof current.data === 'object' ? (current.data as Record<string, unknown>) : {};
    const { version: _v, ...incoming } = parsed;
    const defined = Object.fromEntries(Object.entries(incoming).filter(([, value]) => value !== undefined));
    const data = { ...previous, ...defined };
    res.json(await getAccountStore().putJsonDocument(userId, SETTINGS_KEY, data, version));
  });

  router.get('/profile', async (_req, res) => {
    res.json((await getAccountStore().getJsonDocument(userOf(res), PROFILE_KEY)) ?? null);
  });
  router.put('/profile', costly, body(ACCOUNT_LIMITS.recordBody), async (req, res) => {
    const body = parse(profileBody, req.body);
    const version = body.version ?? null;
    const { version: _v, ...data } = body;
    res.json(await getAccountStore().putJsonDocument(userOf(res), PROFILE_KEY, data, version));
  });

  router.get('/layout', async (_req, res) => {
    res.json((await getAccountStore().getJsonDocument(userOf(res), LAYOUT_KEY)) ?? null);
  });
  router.put('/layout', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    const body = parse(layoutBody, req.body);
    const version = body.version ?? null;
    const { version: _v, ...data } = body;
    res.json(await getAccountStore().putJsonDocument(userOf(res), LAYOUT_KEY, data, version));
  });

  router.get('/training', async (_req, res) => {
    res.json((await getAccountStore().getJsonDocument(userOf(res), TRAINING_KEY)) ?? null);
  });
  router.put('/training', costly, body(ACCOUNT_LIMITS.recordBody), async (req, res) => {
    const body = parse(trainingBody, req.body);
    const version = body.version ?? null;
    const { version: _v, ...data } = body;
    res.json(await getAccountStore().putJsonDocument(userOf(res), TRAINING_KEY, data, version));
  });
  router.post('/training/band-changes', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    const body = parse(bandChangeBody, req.body);
    const sk = bandChangeKey(body.kind, body.at);
    const { kind: _k, at: _a, version, ...change } = body;
    res.json(
      await getAccountStore().putJsonDocument(
        userOf(res),
        sk,
        change,
        version ?? null,
      ),
    );
  });
  router.get('/training/band-changes', costly, async (req, res) => {
    const items = await getAccountStore().listJsonDocuments(userOf(res), 'BANDCHG#');
    res.json({
      changes: items.map(({ sk, version, updatedAt, data }) => {
        const [, kind, at] = sk.split('#');
        return { kind, at: Number(at), version, updatedAt, ...((data as object) ?? {}) };
      }),
    });
  });

  router.get('/library', costly, async (_req, res) => {
    const items = await getAccountStore().listJsonDocuments(userOf(res), 'LIBRARY#');
    res.json({
      workouts: items.map(({ sk, version, updatedAt, data }) => {
        const stored = data as { workout?: unknown; ai?: unknown } | null;
        const wrapped = Boolean(stored && typeof stored === 'object' && stored.workout && stored.ai);
        return {
          id: sk.slice('LIBRARY#'.length),
          version,
          updatedAt,
          workout: wrapped ? stored!.workout : data,
          ai: wrapped ? stored!.ai : null,
        };
      }),
    });
  });
  router.put('/library/:id', costly, body(ACCOUNT_LIMITS.recordBody), async (req, res) => {
    const id = workoutId(req);
    const body = parse(libraryWorkoutBody, req.body);
    const version = body.version ?? null;
    const stored = body.ai ? { workout: body.workout, ai: body.ai } : body.workout;
    res.json(
      await getAccountStore().putJsonDocument(
        userOf(res),
        libraryKey(id),
        stored,
        version,
      ),
    );
  });
  router.delete('/library/:id', costly, async (req, res) => {
    await getAccountStore().deleteDocument(userOf(res), libraryKey(workoutId(req)));
    res.status(204).end();
  });

  router.get('/strava', async (_req, res) => {
    const tokens = await getAccountStore().readStravaTokens<{
      athlete?: { id?: number };
    }>(userOf(res));
    res.json({
      connected: Boolean(tokens),
      athleteId: tokens?.athlete?.id ?? null,
    });
  });
  router.delete('/strava', costly, async (_req, res) => {
    await getAccountStore().clearStravaTokens(userOf(res));
    res.status(204).end();
  });
  router.post('/strava/upload', costly, body('6mb'), async (req, res) => {
    const { stravaUploadBody } = await import('../account/schema');
    const body = parse(stravaUploadBody, req.body);
    const store = getAccountStore();
    const userId = userOf(res);
    const tokens = await store.readStravaTokens<import('../strava/oauth').StravaTokens>(userId);
    if (!tokens) {
      throw new AccountError(404, 'not_found', 'Connect Strava in Settings first');
    }
    const settings =
      (await store.getJsonDocument(userId, SETTINGS_KEY))?.data as {
        stravaSportType?: string;
      } | null;
    const { uploadTcx } = await import('../strava/upload');
    const result = await uploadTcx(tokens, {
      tcx: body.tcx,
      name: body.name ?? 'PaddleERG workout',
      sportType: settings?.stravaSportType ?? 'StandUpPaddling',
    });
    await store.saveStravaTokens(userId, result.tokens);
    res.json({ id: result.id, status: result.status, activity_id: result.activity_id });
  });

  router.get('/ai', async (_req, res) => {
    const userId = userOf(res);
    const store = getAccountStore();
    res.json({
      available: isAiConfigured(),
      consent: await store.getAiConsent(userId),
      usage: await readAiUsage(userId),
    });
  });
  router.put('/ai/consent', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    if (!isAiConfigured()) throw new AccountError(503, 'ai_off', 'AI is switched off');
    const { enabled } = parse(consentBody, req.body);
    await getAccountStore().putAiConsent(userOf(res), enabled);
    res.json({ consent: enabled });
  });
  router.delete('/ai', costly, async (_req, res) => {
    await getAccountStore().deleteAiData(userOf(res));
    res.status(204).end();
  });

  router.get('/goals', async (_req, res) => {
    const userId = userOf(res);
    const store = getAccountStore();
    res.json({
      ...(await readGoalsState(userId)),
      ai: { available: isAiConfigured(), consent: await store.getAiConsent(userId) },
    });
  });
  router.put('/goals', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    const input = parse(goalTextBody, req.body);
    res.json(await saveGoalText(userOf(res), input));
  });
  router.post('/ai/chat', costly, body('1mb'), async (req, res) => {
    const input = parse(chatBody, req.body);
    res.json(await takeChatTurn(userOf(res), input));
  });
  router.get('/plans', async (_req, res) => {
    res.json(await listSavedPlans(userOf(res)));
  });
  router.get('/plans/:id', async (req, res) => {
    const id = parse(z.string().min(8).max(64), req.params.id);
    res.json({ plan: await readSavedPlan(userOf(res), id) });
  });
  router.post('/plans/:id/activate', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    const id = parse(z.string().min(8).max(64), req.params.id);
    res.json({ plan: await activatePlan(userOf(res), id) });
  });
  router.delete('/plans/:id', costly, async (req, res) => {
    const id = parse(z.string().min(8).max(64), req.params.id);
    res.json(await deleteSavedPlan(userOf(res), id));
  });
  router.get('/plan', async (_req, res) => {
    res.json({ plan: await readAcceptedPlan(userOf(res)) });
  });
  router.post('/plan/accept', costly, body(ACCOUNT_LIMITS.smallBody), async (_req, res) => {
    res.json({ plan: await acceptPlan(userOf(res)) });
  });
  router.post('/plan/advance', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    const input = parse(z.strictObject({ sessionId: z.string().min(8).max(64) }), req.body);
    res.json({ plan: await advancePlan(userOf(res), input.sessionId) });
  });
  router.post('/plan/baseline', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    const input = parse(
      z.strictObject({
        action: z.enum(['skip', 'gentle', 'standard', 'retest']),
        proposed: z.boolean().optional(),
      }),
      req.body
    );
    res.json({
      plan: await changePlanBaseline(userOf(res), input.action, input.proposed === true),
    });
  });
  router.post('/ai/workouts/save', costly, body(ACCOUNT_LIMITS.smallBody), async (_req, res) => {
    res.json(await saveProposedWorkout(userOf(res)));
  });
  router.post('/ai/workouts/today', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    const input = parse(chooseTodayBody, req.body ?? {});
    res.json(await chooseTodayWorkout(userOf(res), input));
  });
  router.get('/mcp', async (_req, res) => {
    const prefs = await readMcpPrefs(userOf(res));
    res.json({
      enabled: prefs.enabled,
      hasToken: Boolean(prefs.tokenHash),
      canRevealToken: Boolean(prefs.tokenHash && prefs.encryptedToken),
      createdAt: prefs.createdAt,
      path: '/mcp',
    });
  });
  router.put('/mcp', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    const input = parse(z.strictObject({ enabled: z.boolean() }), req.body);
    const prefs = await setMcpEnabled(userOf(res), input.enabled);
    res.json({
      enabled: prefs.enabled,
      hasToken: Boolean(prefs.tokenHash),
      canRevealToken: Boolean(prefs.tokenHash && prefs.encryptedToken),
      createdAt: prefs.createdAt,
      path: '/mcp',
    });
  });
  router.post('/mcp/token/reveal', costly, async (_req, res) => {
    res.json({ token: await revealMcpToken(userOf(res)) });
  });
  router.post('/mcp/token', costly, async (_req, res) => {
    const created = await createMcpToken(userOf(res));
    res.json({
      token: created.token,
      enabled: created.prefs.enabled,
      hasToken: true,
      canRevealToken: true,
      createdAt: created.prefs.createdAt,
      path: '/mcp',
    });
  });
  router.delete('/mcp/token', costly, async (_req, res) => {
    const prefs = await revokeMcpToken(userOf(res));
    res.json({ enabled: prefs.enabled, hasToken: false, createdAt: null, path: '/mcp' });
  });

  router.get('/safety', async (_req, res) => {
    res.json(await readSafety(userOf(res)));
  });
  router.put('/safety', costly, body(ACCOUNT_LIMITS.smallBody), async (req, res) => {
    parse(safetyBody, req.body);
    res.json(await putSafety(userOf(res)));
  });

  router.use(() => {
    throw new AccountError(404, 'not_found', 'Not found');
  });
  router.use(sendFailure);
  return router;
}
