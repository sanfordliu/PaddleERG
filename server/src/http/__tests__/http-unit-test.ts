import type { Request } from 'express';
import { parseCookies } from '../../auth/parseCookies';
import { createOneTimeSessions } from '../oneTimeSessions';
import { assertBrowserOrigin, OriginRejected } from '../origins';

function req(headers: Record<string, string | undefined>): Request {
  return {
    get(name: string) {
      return headers[name.toLowerCase()] ?? headers[name];
    },
  } as unknown as Request;
}

describe('cookies, origins, and one-time sessions', () => {
  const prev = { ...process.env };

  afterEach(() => {
    process.env = { ...prev };
  });

  test('parseCookies ignores empty parts and keeps undecodable values', () => {
    expect(parseCookies(req({}))).toEqual({});
    expect(
      parseCookies(req({ cookie: 'a=1; ; b=hello%20world; bad=%E0%A4%A; c' }))
    ).toEqual({ a: '1', b: 'hello world', bad: '%E0%A4%A' });
  });

  test('pinned origins reject a foreign browser write', () => {
    process.env.CORS_ORIGINS = 'http://app.test';
    expect(() =>
      assertBrowserOrigin(req({ origin: 'http://evil.test', 'sec-fetch-site': 'cross-site' }))
    ).toThrow(OriginRejected);
    expect(() => assertBrowserOrigin(req({ origin: 'http://app.test' }))).not.toThrow();
    expect(() => assertBrowserOrigin(req({ referer: 'not a url' }))).not.toThrow();
  });

  test('one-time sessions can be taken only once', () => {
    const sessions = createOneTimeSessions<string>(60_000);
    const sid = sessions.create('secret');
    expect(sessions.take(sid)).toBe('secret');
    expect(sessions.take(sid)).toBeNull();
    expect(sessions.take('missing')).toBeNull();
  });
});
