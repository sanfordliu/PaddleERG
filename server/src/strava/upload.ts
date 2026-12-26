import { refreshAccessToken, type StravaTokens } from './oauth';

async function ensureAccessToken(tokens: StravaTokens): Promise<string> {
  if (tokens.expires_at * 1000 > Date.now() + 60_000) return tokens.access_token;
  const next = await refreshAccessToken(tokens.refresh_token);
  Object.assign(tokens, next);
  return next.access_token;
}

export async function uploadTcx(
  tokens: StravaTokens,
  options: {
    tcx: string;
    name: string;
    sportType: string;
    description?: string;
    externalId?: string;
  },
): Promise<{ id: number; status: string; activity_id: number | null; tokens: StravaTokens }> {
  const accessToken = await ensureAccessToken(tokens);
  const form = new FormData();
  form.append('file', new Blob([options.tcx], { type: 'application/xml' }), 'paddleerg.tcx');
  form.append('data_type', 'tcx');
  form.append('name', options.name);
  form.append('sport_type', options.sportType);
  form.append('trainer', '1');
  if (options.description?.trim()) form.append('description', options.description.trim());
  if (options.externalId) form.append('external_id', options.externalId);

  const res = await fetch('https://www.strava.com/api/v3/uploads', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
  });
  const data = (await res.json()) as {
    id?: number;
    status?: string;
    activity_id?: number | null;
    message?: string;
  };
  if (!res.ok) {
    throw new Error(data.message ?? `Strava upload failed (${res.status})`);
  }
  return {
    id: data.id ?? 0,
    status: data.status ?? 'unknown',
    activity_id: data.activity_id ?? null,
    tokens,
  };
}