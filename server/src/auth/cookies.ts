import type { CookieOptions, Request, Response } from 'express';
import { parseCookies } from './parseCookies';

export const SESSION_COOKIE = 'paddleerg_sid';

function secure(req: Request): boolean {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  return req.secure || process.env.NODE_ENV === 'production';
}

function sessionCookieOptions(req: Request): CookieOptions {
  return {
    httpOnly: true,
    secure: secure(req),
    sameSite: 'lax',
    path: '/',
    maxAge: 30 * 86_400_000,
  };
}

export function readSessionId(req: Request): string | null {
  const raw = parseCookies(req)[SESSION_COOKIE];
  return typeof raw === 'string' && raw.length >= 16 ? raw : null;
}

export function setSessionCookie(req: Request, res: Response, sid: string): void {
  res.cookie(SESSION_COOKIE, sid, sessionCookieOptions(req));
}

export function clearSessionCookie(req: Request, res: Response): void {
  res.clearCookie(SESSION_COOKIE, { ...sessionCookieOptions(req), maxAge: undefined });
}