import request from 'supertest';
import {
  CLIENT,
  configureCognito,
  token,
  trustTestKeys,
} from '../../account/__tests__/fixtures';
import { createApp } from '../../app';
import * as idp from '../../cognito/idp';
import { secretHash } from '../../cognito/secretHash';
import { _clearAllBrowserSessions, createBrowserSession } from '../browserSession';
import type { Request, Response as ExpressResponse } from 'express';

const UUID = '34e81438-c061-708b-b79e-f51c55f0da59';
const EMAIL = 'a@b.c';

function mockReqRes() {
  let setSid = '';
  const res = {
    cookie(_name: string, value: string) {
      setSid = value;
    },
    clearCookie() {
      setSid = '';
    },
    getSid: () => setSid,
  } as unknown as ExpressResponse & { getSid: () => string };
  const req = {
    secure: false,
    get() {
      return null;
    },
  } as unknown as Request;
  return { req, res };
}

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as globalThis.Response;
}

describe('browser session refresh secret hash', () => {
  const prev = { ...process.env };
  const fetchMock = jest.fn();

  beforeEach(() => {
    process.env = { ...prev };
    delete process.env.DATA_TABLE_NAME;
    delete process.env.TOKEN_ENCRYPTION_KEY;
    configureCognito();
    process.env.CLIENT_RETURN_URL = 'http://app.test';
    trustTestKeys();
    _clearAllBrowserSessions();
    global.fetch = fetchMock as unknown as typeof fetch;
    fetchMock.mockReset();
  });

  afterEach(() => {
    process.env = { ...prev };
    _clearAllBrowserSessions();
    jest.restoreAllMocks();
  });

  function expiredSessionTokens(username: string) {
    const past = Math.floor(Date.now() / 1000) - 60;
    return {
      accessToken: token(UUID, { exp: past, username }),
      idToken: token(UUID, {
        token_use: 'id',
        aud: CLIENT,
        email: EMAIL,
        'cognito:username': username,
        exp: past,
      }),
      refreshToken: 'refresh-1',
      expiresAt: past,
      email: EMAIL,
      username,
      sub: UUID,
    };
  }

  function refreshedTokens(username: string) {
    return {
      accessToken: token(UUID, { username }),
      idToken: token(UUID, {
        token_use: 'id',
        aud: CLIENT,
        email: EMAIL,
        'cognito:username': username,
      }),
      refreshToken: 'refresh-1',
    };
  }

  async function signedInAgent(username: string) {
    const { req, res } = mockReqRes();
    await createBrowserSession(req, res, expiredSessionTokens(username));
    const sid = (res as ExpressResponse & { getSid: () => string }).getSid();
    const agent = request.agent(createApp());
    agent.set('Cookie', `paddleerg_sid=${sid}`);
    return agent;
  }

  test('GET /auth/me refreshes with the Cognito username when email is an alias', async () => {
    const next = refreshedTokens(UUID);
    fetchMock.mockResolvedValue(
      jsonResponse({
        AuthenticationResult: {
          AccessToken: next.accessToken,
          IdToken: next.idToken,
          RefreshToken: next.refreshToken,
          ExpiresIn: 3600,
        },
      })
    );

    const agent = await signedInAgent(UUID);
    const me = await agent.get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.userId).toBe(UUID);
    expect(me.body.user.email).toBe(EMAIL);

    const refreshCall = fetchMock.mock.calls.find((call) => {
      const body = JSON.parse(call[1].body as string) as { AuthFlow?: string };
      return body.AuthFlow === 'REFRESH_TOKEN_AUTH';
    });
    expect(refreshCall).toBeTruthy();
    const body = JSON.parse(refreshCall![1].body as string);
    expect(body.AuthParameters.SECRET_HASH).toBe(secretHash(UUID, CLIENT, 'secret'));
    expect(body.AuthParameters.SECRET_HASH).not.toBe(secretHash(EMAIL, CLIENT, 'secret'));
  });

  test('passkey registration start succeeds after the access token expires', async () => {
    const next = refreshedTokens(UUID);
    fetchMock.mockResolvedValue(
      jsonResponse({
        AuthenticationResult: {
          AccessToken: next.accessToken,
          IdToken: next.idToken,
          ExpiresIn: 3600,
        },
      })
    );
    const start = jest.spyOn(idp, 'startWebAuthnRegistration').mockResolvedValue({ challenge: 'ok' });

    const agent = await signedInAgent(UUID);
    const started = await agent.post('/auth/passkey/register/start').send({});
    expect(started.status).toBe(200);
    expect(started.body.credentialCreationOptions).toEqual({ challenge: 'ok' });
    expect(start).toHaveBeenCalledWith(next.accessToken);

    const refreshCall = fetchMock.mock.calls.find((call) => {
      const body = JSON.parse(call[1].body as string) as { AuthFlow?: string };
      return body.AuthFlow === 'REFRESH_TOKEN_AUTH';
    });
    const body = JSON.parse(refreshCall![1].body as string);
    expect(body.AuthParameters.SECRET_HASH).toBe(secretHash(UUID, CLIENT, 'secret'));
  });

  test('refresh still hashes the email when that is the Cognito username', async () => {
    const next = refreshedTokens(EMAIL);
    fetchMock.mockResolvedValue(
      jsonResponse({
        AuthenticationResult: {
          AccessToken: next.accessToken,
          IdToken: next.idToken,
          ExpiresIn: 3600,
        },
      })
    );

    const agent = await signedInAgent(EMAIL);
    expect((await agent.get('/auth/me')).status).toBe(200);
    const refreshCall = fetchMock.mock.calls.find((call) => {
      const body = JSON.parse(call[1].body as string) as { AuthFlow?: string };
      return body.AuthFlow === 'REFRESH_TOKEN_AUTH';
    });
    const body = JSON.parse(refreshCall![1].body as string);
    expect(body.AuthParameters.SECRET_HASH).toBe(secretHash(EMAIL, CLIENT, 'secret'));
  });
});
