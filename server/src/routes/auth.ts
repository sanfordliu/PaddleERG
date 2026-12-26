import { Router, type Response } from 'express';
import { getCognitoConfig, isCognitoConfigured } from '../cognito/config';
import {
  CognitoError,
  completePasskeySignIn,
  completeWebAuthnRegistration,
  confirmEmailOtp,
  confirmForgotPassword,
  confirmSignUp,
  forgotPassword,
  globalSignOut,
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
  takePkceVerifier,
} from '../cognito/oauth';
import { createAuthSession, takeAuthSession } from '../cognito/sessions';
import { normalizeEmail, passwordMeetsPolicy, requireString } from '../cognito/validate';

export const authRouter = Router();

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

function sendOutcome(res: Response, outcome: AuthOutcome) {
  if (outcome.kind === 'tokens') {
    res.json({ status: 'signed_in', tokens: outcome.tokens });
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
    sendOutcome(res, outcome);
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
    sendOutcome(res, await startEmailOtp(email));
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
    sendOutcome(res, outcome);
  } catch (e) {
    sendError(res, e);
  }
});

authRouter.post('/auth/signin/passkey', async (req, res) => {
  if (!requireConfigured(res)) return;
  const email = normalizeEmail(req.body?.email);
  if (!email) {
    res.status(400).json({ error: 'Enter a valid email address' });
    return;
  }
  try {
    sendOutcome(res, await startPasskeySignIn(email));
  } catch (e) {
    sendError(res, e);
  }
});

authRouter.post('/auth/signin/passkey/complete', async (req, res) => {
  if (!requireConfigured(res)) return;
  const email = normalizeEmail(req.body?.email);
  if (!email) {
    res.status(400).json({ error: 'Enter a valid email address' });
    return;
  }
  try {
    if (req.body?.credential == null) {
      res.status(400).json({ error: 'credential is required' });
      return;
    }
    const outcome = await completePasskeySignIn(
      email,
      requireString(req.body?.session, 'session'),
      req.body.credential
    );
    sendOutcome(res, outcome);
  } catch (e) {
    sendError(res, e);
  }
});

authRouter.post('/auth/refresh', async (req, res) => {
  if (!requireConfigured(res)) return;
  try {
    const tokens = await refreshTokens(
      requireString(req.body?.refreshToken, 'refreshToken'),
      requireString(req.body?.username, 'username')
    );
    res.json({ tokens });
  } catch (e) {
    sendError(res, e, 502);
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
    const options = await startWebAuthnRegistration(requireString(req.body?.accessToken, 'accessToken'));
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
    await completeWebAuthnRegistration(
      requireString(req.body?.accessToken, 'accessToken'),
      req.body.credential
    );
    res.json({ status: 'registered' });
  } catch (e) {
    sendError(res, e);
  }
});

authRouter.post('/auth/signout', async (req, res) => {
  if (!requireConfigured(res)) return;
  try {
    const accessToken = typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : '';
    if (accessToken) {
      try {
        await globalSignOut(accessToken);
      } catch {
        // Local sign-out still succeeds if Cognito revoke fails.
      }
    }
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
    res.redirect(302, beginSocialAuthorize(provider));
  } catch (e) {
    sendError(res, e);
  }
});

authRouter.get('/auth/callback', async (req, res) => {
  const returnBase = clientReturnBase();
  if (typeof req.query.error === 'string' && req.query.error) {
    const params = new URLSearchParams({ error: req.query.error });
    res.redirect(302, `${returnBase}?${params.toString()}`);
    return;
  }
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  if (!code) {
    res.redirect(302, `${returnBase}?error=missing_code`);
    return;
  }
  const verifier = state ? takePkceVerifier(state) : null;
  if (!verifier) {
    res.redirect(302, `${returnBase}?error=invalid_state`);
    return;
  }
  try {
    const tokens = await exchangeAuthorizationCode(code, verifier);
    const sid = createAuthSession(tokens);
    res.redirect(302, `${returnBase}?sid=${encodeURIComponent(sid)}`);
  } catch (e) {
    const params = new URLSearchParams({
      error: e instanceof Error ? e.message : String(e),
    });
    res.redirect(302, `${returnBase}?${params.toString()}`);
  }
});

authRouter.get('/auth/session/:sid', (req, res) => {
  const tokens = takeAuthSession(req.params.sid);
  if (!tokens) {
    res.status(404).json({ error: 'Session not found or already used' });
    return;
  }
  res.json({ tokens });
});
