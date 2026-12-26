import cors from 'cors';
import { getCorsOrigins } from '../strava/config';

/** Credentials require an explicit allow-list; wildcard CORS cannot use cookies. */
export function corsMiddleware() {
  const origins = getCorsOrigins();
  if (origins === true) {
    return cors();
  }
  return cors({
    origin: origins,
    credentials: true,
  });
}