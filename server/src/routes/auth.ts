import { Router, type Request, type Response } from 'express';
import {
  bindSessionUser,
  createBrowserSession,
  destroyBrowserSession,
  sessionUserFromRequest,
} from '../auth/browserSession';
import { guardBrowserMutations } from '../http/browserMutations';
import { verifyAccessToken } from '../account/auth';
import { getCognitoConfig, isCognitoConfigured } from '../cognito/config';
import {
  CognitoError,
  completePasskeySignIn,
  completeWebAuthnRegistration,
  confirmEmailOtp,
  confirmForgotPassword,
  confirmSignUp,
  deleteWebAuthnCredential,
  forgotPassword,
  globalSignOut,
  listWebAuthnCredentials,
  refreshTokens,
  resendConfirmation,
  signInWithPassword,
  signUp,
  startEmailOtp,
  startPasskeySignIn,
  startWebAuthnRegistration,
  type AuthOutcome,
} from '../cognito/idp';
import {
  beginSocialAuthorize,
  exchangeAuthorizationCode,
  isSocialProvider,
  peekPkceNative,
  takePkceSession,
} from '../cognito/oauth';
import {
  nativeClientReturnUrl,
  wantsNativeClientReturn,
  webClientReturnUrl,
} from '../http/nativeReturn';
import { createAuthSession, takeAuthSession } from '../cognito/sessions';
import {
  normalizeEmail,
  passkeyUsernameFromBody,
  passwordMeetsPolicy,
  requireString,
} from '../cognito/validate';
import { rateLimit } from 'express-rate-limit';

export function createAuthRouter() {
  const authRouter = Router();

  authRouter.use(guardBrowserMutations);
  authRouter.use(
    rateLimit({
      windowMs: 60_000,
      limit: 40,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: 'Too many requests. Try again soon', code: 'busy' },
    })
  );

  function wantsBearerTokens(req: Request): boolean {
    return req.get('x-paddleerg-native') === '1';
  }

  function sendError(res: Response, err: unknown, fallbackStatus = 400) {
    if (err instanceof CognitoError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    const status = /not configured/i.test(message) ? 503 : fallbackStatus;
    res.status(status).json({ error: message });
  }

  function requireConfigured(res: Response): boolean {
    if (isCognitoConfigured()) return true;
    res.status(503).json({
      error:
        'Cognito is not configured. Set COGNITO_REGION, COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID, COGNITO_CLIENT_SECRET, and COGNITO_DOMAIN.',
    });
    return false;
  }

  async function sendOutcome(req: Request, res: Response, outcome: AuthOutcome) {
    if (outcome.kind === 'tokens') {
      if (wantsBearerTokens(req)) {
        res.json({ status: 'signed_in', tokens: outcome.tokens });
        return;
      }
      const user = await createBrowserSession(req, res, outcome.tokens);
      res.json({
        status: 'signed_in',
        user: {
          userId: user.userId,
          email: user.email,
          accessTokenExpiresAt: user.accessTokenExpiresAt,
        },
      });
      return;
    }
    res.json({
      status: 'challenge',
      challengeName: outcome.challenge.challengeName,
      session: outcome.challenge.session,
      challengeParameters: outcome.challenge.challengeParameters,
      availableChallenges: outcome.challenge.availableChallenges,
    });
  }

  function clientReturnBase(): string {
    const url = process.env.CLIENT_RETURN_URL?.trim() || 'http://localhost:8081';
    return `${url.replace(/\/$/, '')}/auth-callback`;
  }

  function authReturnUrl(native: boolean, params: URLSearchParams): string {
    return native
      ? nativeClientReturnUrl('auth-callback', params)
      : webClientReturnUrl(clientReturnBase(), params);
  }

  /** Native clients send the access token; the web uses the httpOnly session cookie. */
  async function accessTokenForSignedInRequest(
    req: Request,
    signedOutMessage = 'Sign in before adding a passkey'
  ): Promise<string> {
    const fromBody = typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : '';
    if (fromBody) {
      try {
        await verifyAccessToken(fromBody);
      } catch {
        throw new CognitoError('Sign in again to continue', 401, 'NotAuthorizedException');
      }
      return fromBody;
    }
    const { accessTokenFromRequest } = await import('../auth/browserSession');
    const fromCookie = await accessTokenFromRequest(req);
    if (!fromCookie) {
      throw new CognitoError(signedOutMessage, 401, 'NotAuthorizedException');
    }
    return fromCookie;
  }

  authRouter.get('/auth/config', (_req, res) => {
    if (!isCognitoConfigured()) {
      res.json({
        configured: false,
        methods: { email: false, google: false, apple: false, passkey: false },
      });
      return;
    }
    const config = getCognitoConfig();
    res.json({
      configured: true,
      methods: {
        email: true,
        google: config.googleEnabled,
        apple: config.appleEnabled,
        passkey: true,
      },
    });
  });

  authRouter.post('/auth/signup', async (req, res) => {
    if (!requireConfigured(res)) return;
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      res.status(400).json({ error: 'Enter a valid email address' });
      return;
    }
    try {
      const password = requireString(req.body?.password, 'password');
      if (!passwordMeetsPolicy(password)) {
        res.status(400).json({
          error: 'Password must be at least 8 characters and include uppercase, lowercase, and a number',
        });
        return;
      }
      const result = await signUp(email, password);
      res.json({ status: result.userConfirmed ? 'confirmed' : 'confirm_required', email });
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/confirm', async (req, res) => {
    if (!requireConfigured(res)) return;
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      res.status(400).json({ error: 'Enter a valid email address' });
      return;
    }
    try {
      await confirmSignUp(email, requireString(req.body?.code, 'code'));
      res.json({ status: 'confirmed' });
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/resend', async (req, res) => {
    if (!requireConfigured(res)) return;
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      res.status(400).json({ error: 'Enter a valid email address' });
      return;
    }
    try {
      await resendConfirmation(email);
      res.json({ status: 'sent' });
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/signin/password', async (req, res) => {
    if (!requireConfigured(res)) return;
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      res.status(400).json({ error: 'Enter a valid email address' });
      return;
    }
    try {
      const outcome = await signInWithPassword(email, requireString(req.body?.password, 'password'));
      await sendOutcome(req, res, outcome);
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/signin/email-otp', async (req, res) => {
    if (!requireConfigured(res)) return;
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      res.status(400).json({ error: 'Enter a valid email address' });
      return;
    }
    try {
      await sendOutcome(req, res, await startEmailOtp(email));
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/signin/email-otp/confirm', async (req, res) => {
    if (!requireConfigured(res)) return;
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      res.status(400).json({ error: 'Enter a valid email address' });
      return;
    }
    try {
      const outcome = await confirmEmailOtp(
        email,
        requireString(req.body?.session, 'session'),
        requireString(req.body?.code, 'code')
      );
      await sendOutcome(req, res, outcome);
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/signin/passkey', async (req, res) => {
    if (!requireConfigured(res)) return;
    const username = passkeyUsernameFromBody(req.body);
    if (!username) {
      res.status(400).json({ error: 'Enter a valid email address or use a passkey' });
      return;
    }
    try {
      // A probe assertion is not proof of identity. Ignore any credential on start.
      await sendOutcome(req, res, await startPasskeySignIn(username));
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/signin/passkey/complete', async (req, res) => {
    if (!requireConfigured(res)) return;
    const username = passkeyUsernameFromBody(req.body);
    if (!username) {
      res.status(400).json({ error: 'Enter a valid email address or use a passkey' });
      return;
    }
    try {
      if (req.body?.credential == null) {
        res.status(400).json({ error: 'credential is required' });
        return;
      }
      const outcome = await completePasskeySignIn(
        username,
        requireString(req.body?.session, 'session'),
        req.body.credential
      );
      await sendOutcome(req, res, outcome);
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/refresh', async (req, res) => {
    if (!requireConfigured(res)) return;
    try {
      const existing = await sessionUserFromRequest(req);
      if (existing && !wantsBearerTokens(req)) {
        res.json({ status: 'signed_in', user: existing });
        return;
      }
      const tokens = await refreshTokens(
        requireString(req.body?.refreshToken, 'refreshToken'),
        requireString(req.body?.username, 'username')
      );
      if (wantsBearerTokens(req)) {
        res.json({ tokens });
        return;
      }
      const user = await createBrowserSession(req, res, tokens);
      res.json({
        status: 'signed_in',
        user: {
          userId: user.userId,
          email: user.email,
          accessTokenExpiresAt: user.accessTokenExpiresAt,
        },
      });
    } catch (e) {
      sendError(res, e, 502);
    }
  });

  authRouter.get('/auth/me', async (req, res) => {
    if (!requireConfigured(res)) return;
    if (wantsBearerTokens(req)) {
      res.status(400).json({ error: 'Use Authorization for native clients' });
      return;
    }
    const user = await sessionUserFromRequest(req);
    if (!user) {
      res.status(401).json({ error: 'Not signed in', code: 'unauthorized' });
      return;
    }
    res.json({ user });
  });

  authRouter.post('/auth/import', async (req, res) => {
    if (!requireConfigured(res)) return;
    if (wantsBearerTokens(req)) {
      res.status(400).json({ error: 'Native clients keep bearer tokens' });
      return;
    }
    try {
      const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(req.get('authorization') ?? '')?.[1];
      if (!token) {
        res.status(401).json({ error: 'Sign in again to continue', code: 'unauthorized' });
        return;
      }
      const userId = await verifyAccessToken(token);
      const tokens = req.body?.tokens;
      if (
        tokens &&
        typeof tokens === 'object' &&
        typeof tokens.accessToken === 'string' &&
        typeof tokens.refreshToken === 'string' &&
        typeof tokens.idToken === 'string'
      ) {
        const bound = await bindSessionUser(tokens);
        if (bound !== userId) {
          res.status(403).json({ error: 'Tokens belong to a different account', code: 'user_mismatch' });
          return;
        }
        const user = await createBrowserSession(req, res, {
          accessToken: tokens.accessToken,
          idToken: tokens.idToken,
          refreshToken: tokens.refreshToken,
          expiresAt: 0,
        });
        res.json({
          status: 'imported',
          user: {
            userId: user.userId,
            email: user.email,
            accessTokenExpiresAt: user.accessTokenExpiresAt,
          },
        });
        return;
      }
      const user = await createBrowserSession(req, res, {
        accessToken: token,
        idToken: typeof req.body?.idToken === 'string' ? req.body.idToken : '',
        refreshToken: requireString(req.body?.refreshToken, 'refreshToken'),
        expiresAt: 0,
      });
      res.json({
        status: 'imported',
        user: {
          userId: user.userId,
          email: user.email,
          accessTokenExpiresAt: user.accessTokenExpiresAt,
        },
      });
    } catch (e) {
      sendError(res, e, 401);
    }
  });

  authRouter.post('/auth/forgot', async (req, res) => {
    if (!requireConfigured(res)) return;
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      res.status(400).json({ error: 'Enter a valid email address' });
      return;
    }
    try {
      await forgotPassword(email);
      res.json({ status: 'sent' });
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/forgot/confirm', async (req, res) => {
    if (!requireConfigured(res)) return;
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      res.status(400).json({ error: 'Enter a valid email address' });
      return;
    }
    try {
      const password = requireString(req.body?.password, 'password');
      if (!passwordMeetsPolicy(password)) {
        res.status(400).json({
          error: 'Password must be at least 8 characters and include uppercase, lowercase, and a number',
        });
        return;
      }
      await confirmForgotPassword(email, requireString(req.body?.code, 'code'), password);
      res.json({ status: 'reset' });
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/passkey/register/start', async (req, res) => {
    if (!requireConfigured(res)) return;
    try {
      const options = await startWebAuthnRegistration(await accessTokenForSignedInRequest(req));
      res.json({ credentialCreationOptions: options });
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/passkey/register/complete', async (req, res) => {
    if (!requireConfigured(res)) return;
    try {
      if (req.body?.credential == null) {
        res.status(400).json({ error: 'credential is required' });
        return;
      }
      await completeWebAuthnRegistration(await accessTokenForSignedInRequest(req), req.body.credential);
      res.json({ status: 'registered' });
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/passkey/list', async (req, res) => {
    if (!requireConfigured(res)) return;
    try {
      const credentials = await listWebAuthnCredentials(
        await accessTokenForSignedInRequest(req, 'Sign in before viewing passkeys')
      );
      res.json({ credentials });
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/passkey/revoke', async (req, res) => {
    if (!requireConfigured(res)) return;
    try {
      const credentialId = typeof req.body?.credentialId === 'string' ? req.body.credentialId.trim() : '';
      if (!credentialId) {
        res.status(400).json({ error: 'credentialId is required' });
        return;
      }
      await deleteWebAuthnCredential(
        await accessTokenForSignedInRequest(req, 'Sign in before removing a passkey'),
        credentialId
      );
      res.json({ status: 'revoked' });
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.post('/auth/signout', async (req, res) => {
    if (!requireConfigured(res)) return;
    try {
      let accessToken = typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : '';
      if (!accessToken) {
        const { accessTokenFromRequest } = await import('../auth/browserSession');
        accessToken = (await accessTokenFromRequest(req)) ?? '';
      }
      if (accessToken) {
        try {
          await globalSignOut(accessToken);
        } catch {
          // Local sign-out still succeeds if Cognito revoke fails.
        }
      }
      await destroyBrowserSession(req, res);
      res.json({ status: 'signed_out' });
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.get('/auth/authorize', (req, res) => {
    if (!requireConfigured(res)) return;
    const provider = typeof req.query.provider === 'string' ? req.query.provider : '';
    if (!isSocialProvider(provider)) {
      res.status(400).json({ error: 'provider must be Google or SignInWithApple' });
      return;
    }
    try {
      res.redirect(302, beginSocialAuthorize(provider, wantsNativeClientReturn(req)));
    } catch (e) {
      sendError(res, e);
    }
  });

  authRouter.get('/auth/callback', async (req, res) => {
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const native = state ? peekPkceNative(state) : false;
    if (typeof req.query.error === 'string' && req.query.error) {
      const params = new URLSearchParams({ error: req.query.error });
      res.redirect(302, authReturnUrl(native, params));
      return;
    }
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (!code) {
      res.redirect(302, authReturnUrl(native, new URLSearchParams({ error: 'missing_code' })));
      return;
    }
    const session = state ? takePkceSession(state) : null;
    if (!session) {
      res.redirect(302, authReturnUrl(native, new URLSearchParams({ error: 'invalid_state' })));
      return;
    }
    try {
      const tokens = await exchangeAuthorizationCode(code, session.verifier);
      const sid = createAuthSession(tokens);
      res.redirect(
        302,
        authReturnUrl(session.native, new URLSearchParams({ sid }))
      );
    } catch {
      res.redirect(302, authReturnUrl(session.native, new URLSearchParams({ error: 'sign_in_failed' })));
    }
  });

  authRouter.get('/auth/session/:sid', (req, res) => {
    const tokens = takeAuthSession(req.params.sid);
    if (!tokens) {
      res.status(404).json({ error: 'Session not found or already used' });
      return;
    }
    if (wantsBearerTokens(req)) {
      res.json({ tokens });
      return;
    }
    res.status(400).json({
      error: 'Claim this session with POST /auth/session/:sid/claim and credentials',
      code: 'use_claim',
    });
  });

  authRouter.post('/auth/session/:sid/claim', async (req, res) => {
    const tokens = takeAuthSession(req.params.sid);
    if (!tokens) {
      res.status(404).json({ error: 'Session not found or already used' });
      return;
    }
    if (wantsBearerTokens(req)) {
      res.json({ status: 'signed_in', tokens });
      return;
    }
    try {
      const user = await createBrowserSession(req, res, tokens);
      res.json({
        status: 'signed_in',
        user: {
          userId: user.userId,
          email: user.email,
          accessTokenExpiresAt: user.accessTokenExpiresAt,
        },
      });
    } catch (e) {
      sendError(res, e);
    }
  });

  return authRouter;
}
