import { createHash, randomBytes } from 'crypto';
import { AccountError } from '../account/errors';
import { getAccountStore, MCP_PREFS_KEY, mcpTokenPk } from '../account/store';

export interface McpPrefs {
  enabled: boolean;
  tokenHash: string | null;
  createdAt: number | null;
}

const TOKEN_PREFIX = 'pemcp_';

export function hashMcpToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function readPrefs(data: unknown): McpPrefs {
  const raw = (data ?? {}) as { enabled?: unknown; tokenHash?: unknown; createdAt?: unknown };
  return {
    enabled: raw.enabled === true,
    tokenHash: typeof raw.tokenHash === 'string' && raw.tokenHash ? raw.tokenHash : null,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : null,
  };
}

export async function readMcpPrefs(userId: string): Promise<McpPrefs> {
  const doc = await getAccountStore().getJsonDocument(userId, MCP_PREFS_KEY);
  return readPrefs(doc?.data);
}

async function writePrefs(userId: string, prefs: McpPrefs): Promise<McpPrefs> {
  const store = getAccountStore();
  const current = await store.getJsonDocument(userId, MCP_PREFS_KEY);
  await store.putJsonDocument(userId, MCP_PREFS_KEY, prefs, current?.version ?? null);
  return prefs;
}

export async function setMcpEnabled(userId: string, enabled: boolean): Promise<McpPrefs> {
  const current = await readMcpPrefs(userId);
  return writePrefs(userId, { ...current, enabled });
}

export async function createMcpToken(userId: string): Promise<{ token: string; prefs: McpPrefs }> {
  const store = getAccountStore();
  const current = await readMcpPrefs(userId);
  if (current.tokenHash) {
    await store.deleteLookup(mcpTokenPk(current.tokenHash), 'v1');
  }
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  const tokenHash = hashMcpToken(token);
  await store.putLookup(mcpTokenPk(tokenHash), 'v1', { userId });
  const prefs = await writePrefs(userId, { enabled: true, tokenHash, createdAt: Date.now() });
  return { token, prefs };
}

export async function revokeMcpToken(userId: string): Promise<McpPrefs> {
  const store = getAccountStore();
  const current = await readMcpPrefs(userId);
  if (current.tokenHash) {
    await store.deleteLookup(mcpTokenPk(current.tokenHash), 'v1');
  }
  return writePrefs(userId, { enabled: current.enabled, tokenHash: null, createdAt: null });
}

export async function userIdForMcpToken(authorization: string | undefined): Promise<string> {
  const token = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
  if (!token || !token.startsWith(TOKEN_PREFIX)) {
    throw new AccountError(401, 'unauthorized', 'A valid MCP token is required');
  }
  const store = getAccountStore();
  const hash = hashMcpToken(token);
  const lookup = await store.getLookup(mcpTokenPk(hash), 'v1');
  const userId = typeof lookup?.userId === 'string' ? lookup.userId : null;
  if (!userId) throw new AccountError(401, 'unauthorized', 'A valid MCP token is required');
  const prefs = await readMcpPrefs(userId);
  if (!prefs.enabled || prefs.tokenHash !== hash) {
    throw new AccountError(401, 'unauthorized', 'A valid MCP token is required');
  }
  return userId;
}
