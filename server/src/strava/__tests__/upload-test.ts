import * as oauth from '../oauth';
import { uploadTcx } from '../upload';

describe('uploadTcx', () => {
  const tokens = {
    access_token: 'access',
    refresh_token: 'refresh',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('posts TCX to Strava and returns the upload id', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: 12, status: 'Your activity is ready.', activity_id: 99 }),
    } as Response);

    const result = await uploadTcx(tokens, {
      tcx: '<TrainingCenterDatabase/>',
      name: 'Test',
      sportType: 'Rowing',
    });

    expect(fetchMock).toHaveBeenCalled();
    expect(result).toMatchObject({ id: 12, activity_id: 99, status: 'Your activity is ready.' });
  });

  test('refreshes an expired token before uploading', async () => {
    jest.spyOn(oauth, 'refreshAccessToken').mockResolvedValue({
      access_token: 'fresh',
      refresh_token: 'refresh',
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: 1, status: 'queued', activity_id: null }),
    } as Response);

    const stale = { ...tokens, expires_at: 1 };
  await uploadTcx(stale, { tcx: '<x/>', name: 'Test', sportType: 'Rowing' });
    expect(oauth.refreshAccessToken).toHaveBeenCalledWith('refresh');
  });

  test('throws when Strava rejects the upload', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ message: 'nope' }),
    } as Response);

    await expect(
      uploadTcx(tokens, { tcx: '<x/>', name: 'Test', sportType: 'Rowing', description: '  hi  ', externalId: 'x' })
    ).rejects.toThrow('nope');
  });
});