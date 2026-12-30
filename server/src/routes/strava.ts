import { Router } from 'express';
import { randomBytes } from 'crypto';
import { rateLimit } from 'express-rate-limit';
import { resolveUserId } from '../account/auth';
import { AccountError } from '../account/errors';
import { isStorageConfigured } from '../account/config';
import { getAccountStore } from '../account/store';
import { guardBrowserMutations } from '../http/browserMutations';
import { getStravaConfig } from '../strava/config';
import {
  beginStravaOAuth,
  rememberNativeStravaState,
  takeNativeStravaState,
  takeStravaOAuthUser,
} from '../strava/oauthState';
import { createStravaNativeTicket, takeStravaNativeTicket } from '../strava/nativeTickets';
import {
  nativeClientReturnUrl,
  wantsNativeClientReturn,
  webClientReturnUrl,
} from '../http/nativeReturn';
import {
  buildAuthorizeUrl,
  exchangeAuthorizationCode,
  refreshAccessToken,
} from '../strava/oauth';
import { createSession, takeSession } from '../strava/sessions';

function wantsNativeTokens(req: { get(name: string): string | undefined }): boolean {
  return req.get('x-paddleerg-native') === '1';
}

function publicOAuthError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/access_denied|missing_code|invalid_state/i.test(message)) return message;
  return 'strava_connect_failed';
}

export function createStravaRouter() {
  const stravaRouter = Router();
  stravaRouter.use(guardBrowserMutations);
  stravaRouter.use(
    rateLimit({
      windowMs: 60_000,
      limit: 60,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: 'Too many requests. Try again soon', code: 'busy' },
    })
  );

  function stravaReturnUrl(native: boolean, params: URLSearchParams): string {
    const { clientReturnUrl } = getStravaConfig();
    const returnBase = `${clientReturnUrl.replace(/\/$/, '')}/strava-callback`;
    return native
      ? nativeClientReturnUrl('strava-callback', params)
      : webClientReturnUrl(returnBase, params);
  }

  stravaRouter.post('/strava/native-ticket', async (req, res) => {
    if (!isStorageConfigured()) {
      res.status(503).json({ error: 'Account storage is not configured', code: 'storage_unconfigured' });
      return;
    }
    try {
      const userId = await resolveUserId(req);
      res.json({ ticket: createStravaNativeTicket(userId) });
    } catch {
      res.status(401).json({ error: 'Sign in before connecting Strava', code: 'unauthorized' });
    }
  });

  stravaRouter.get('/strava/authorize', async (req, res) => {
    try {
      const native = wantsNativeClientReturn(req);
      let state =
        typeof req.query.state === 'string' && req.query.state
          ? req.query.state
          : randomBytes(16).toString('hex');
      if (isStorageConfigured()) {
        try {
          const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
          const userId = ticket
            ? takeStravaNativeTicket(ticket)
            : await resolveUserId(req);
          if (!userId) {
            res.status(401).json({ error: 'Sign in before connecting Strava', code: 'unauthorized' });
            return;
          }
          state = beginStravaOAuth(userId, native);
        } catch {
          res.status(401).json({ error: 'Sign in before connecting Strava', code: 'unauthorized' });
          return;
        }
      } else if (native) {
        rememberNativeStravaState(state);
      }
      const url = buildAuthorizeUrl(state);
      res.redirect(302, url);
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  stravaRouter.get('/strava/callback', async (req, res) => {
    const oauthState = typeof req.query.state === 'string' ? req.query.state : '';
    const native = oauthState ? takeNativeStravaState(oauthState) : false;

    if (typeof req.query.error === 'string' && req.query.error) {
      const params = new URLSearchParams({ error: req.query.error });
      res.redirect(302, stravaReturnUrl(native, params));
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (!code) {
      const params = new URLSearchParams({ error: 'missing_code' });
      res.redirect(302, stravaReturnUrl(native, params));
      return;
    }

    try {
      const tokens = await exchangeAuthorizationCode(code);
      const userId = oauthState ? takeStravaOAuthUser(oauthState) : null;
      if (userId && isStorageConfigured()) {
        await getAccountStore().saveStravaTokens(userId, tokens);
        const params = new URLSearchParams({ connected: '1' });
        res.redirect(302, stravaReturnUrl(native, params));
        return;
      }
      const sid = createSession(tokens);
      const params = new URLSearchParams({ sid });
      if (oauthState) params.set('state', oauthState);
      res.redirect(302, stravaReturnUrl(native, params));
    } catch (e) {
      const params = new URLSearchParams({ error: publicOAuthError(e) });
      res.redirect(302, stravaReturnUrl(native, params));
    }
  });

  stravaRouter.get('/strava/session/:sid', (req, res) => {
    if (!wantsNativeTokens(req)) {
      res.status(400).json({
        error: 'Redeem this session with POST /strava/session/:sid/redeem',
        code: 'use_redeem',
      });
      return;
    }
    const tokens = takeSession(req.params.sid);
    if (!tokens) {
      res.status(404).json({ error: 'Session not found or already used' });
      return;
    }
    res.json(tokens);
  });

  stravaRouter.post('/strava/session/:sid/redeem', (req, res) => {
    const tokens = takeSession(req.params.sid);
    if (!tokens) {
      res.status(404).json({ error: 'Session not found or already used' });
      return;
    }
    res.json(tokens);
  });

  stravaRouter.post('/strava/session/:sid/import', async (req, res) => {
    const tokens = takeSession(req.params.sid);
    if (!tokens) {
      res.status(404).json({ error: 'Session not found or already used' });
      return;
    }
    if (!isStorageConfigured()) {
      res.status(503).json({ error: 'Account storage is not set up' });
      return;
    }
    try {
      const userId = await resolveUserId(req);
      await getAccountStore().saveStravaTokens(userId, tokens);
      res.json({ status: 'imported' });
    } catch (e) {
      const unauthorized =
        (e instanceof AccountError && e.status === 401) ||
        (e instanceof Error && /unauthorized/i.test(e.message));
      res.status(unauthorized ? 401 : 500).json({
        error: unauthorized ? 'Sign in again to continue' : 'Could not save the Strava connection',
      });
    }
  });

  stravaRouter.post('/strava/token', async (req, res) => {
    const { grant_type, refresh_token } = req.body ?? {};
    if (grant_type !== 'refresh_token') {
      res.status(400).json({
        error: 'grant_type must be refresh_token (authorization_code is handled via /strava/callback)',
      });
      return;
    }
    if (!refresh_token || typeof refresh_token !== 'string') {
      res.status(400).json({ error: 'refresh_token required' });
      return;
    }
    try {
      const tokens = await refreshAccessToken(refresh_token);
      res.json(tokens);
    } catch {
      res.status(502).json({ error: 'Could not refresh the Strava connection' });
    }
  });

  return stravaRouter;
}
