export type AccountErrorCode =
  | 'unauthorized'
  | 'auth_unavailable'
  | 'storage_unconfigured'
  | 'invalid_request'
  | 'not_found'
  | 'workout_conflict'
  | 'document_conflict'
  | 'stale_upload'
  | 'missing_samples'
  | 'quota_exceeded'
  | 'account_deleting'
  | 'busy'
  | 'ai_off'
  | 'ai_consent'
  | 'ai_limit'
  | 'ai_busy'
  | 'ai_unavailable'
  | 'mcp_off';

/** An expected failure. The message and details are safe to return to the signed-in user. */
export class AccountError extends Error {
  constructor(
    readonly status: number,
    readonly code: AccountErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'AccountError';
  }
}
