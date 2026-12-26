import { randomUUID } from 'crypto';
import request from 'supertest';
import {
  configureCognito,
  createLocalTable,
  token,
  trustTestKeys,
  workout,
} from '../../account/__tests__/fixtures';
import { workoutUpload } from '../../account/schema';
import { resetAccountStoreCache } from '../../account/store';
import { createApp } from '../../app';
import { _clearAllBrowserSessions, createBrowserSession, sessionUserFromRequest } from '../browserSession';
import type { Request, Response } from 'express';

const endpoint = process.env.DATA_TEST_ENDPOINT;

function mockReqRes(cookieSid?: string) {
  let setSid = '';
  const res = {
    cookie(_name: string, value: string) {
      setSid = value;
    },
    clearCookie() {
      setSid = '';
    },
    getSid: () => setSid,
  } as unknown as Response & { getSid: () => string };
  const req = {
    secure: false,
    get(name: string) {
      if (name.toLowerCase() === 'cookie' && cookieSid) return `paddleerg_sid=${cookieSid}`;
      return null;
    },
  } as unknown as Request;
  return { req, res };
}

(endpoint ? describe : describe.skip)('browser sessions in DynamoDB', () => {
  const table = `sess-${randomUUID()}`;
  const prev = { ...process.env };

  beforeAll(async () => {
    process.env.AWS_ACCESS_KEY_ID = 'local';
    process.env.AWS_SECRET_ACCESS_KEY = 'local';
    process.env.DATA_TABLE_NAME = table;
    process.env.DATA_ENDPOINT = endpoint;
    process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString('base64');
    configureCognito();
    trustTestKeys();
    await createLocalTable(endpoint!, table);
    resetAccountStoreCache();
  });

  afterAll(() => {
    process.env = prev;
    _clearAllBrowserSessions();
    resetAccountStoreCache();
  });

  const tokens = {
    accessToken: token('user-1'),
    idToken: token('user-1', { email: 'a@b.c' }),
    refreshToken: 'refresh',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };

  test('session survives resetting the in-memory map (server restart)', async () => {
    _clearAllBrowserSessions();
    const { req, res } = mockReqRes();
    const user = await createBrowserSession(req, res, tokens);
    const sid = (res as Response & { getSid: () => string }).getSid();
    _clearAllBrowserSessions();
    const { req: req2 } = mockReqRes(sid);
    const again = await sessionUserFromRequest(req2);
    expect(again?.userId).toBe(user.userId);
    expect(again?.email).toBe('a@b.c');
  });

  test('sign-out removes the stored session', async () => {
    const { req, res } = mockReqRes();
    await createBrowserSession(req, res, tokens);
    const sid = (res as Response & { getSid: () => string }).getSid();
    const { req: outReq, res: outRes } = mockReqRes(sid);
    const { destroyBrowserSession } = await import('../browserSession');
    await destroyBrowserSession(outReq, outRes);
    const { req: after } = mockReqRes(sid);
    expect(await sessionUserFromRequest(after)).toBeNull();
  });

  test('full account delete removes the browser session', async () => {
    const userId = randomUUID();
    const auth = token(userId);
    const app = createApp();
    const store = (await import('../../account/store')).getAccountStore();
    await store.startUpload(userId, randomUUID(), workoutUpload.parse(workout(1)));
    const { req, res } = mockReqRes();
    await createBrowserSession(req, res, {
      ...tokens,
      accessToken: auth,
      idToken: token(userId, { email: 'del@b.c' }),
    });
    const sid = (res as Response & { getSid: () => string }).getSid();
    await request(app)
      .delete('/api/account/data')
      .set('Authorization', `Bearer ${auth}`)
      .send({ confirm: 'delete-all-my-data' })
      .expect(200);
    const { req: after } = mockReqRes(sid);
    expect(await sessionUserFromRequest(after)).toBeNull();
  }, 60_000);
});