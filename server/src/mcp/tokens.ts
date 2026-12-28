import { createHash, randomBytes } from 'crypto';
import { isTokenEncryptionConfigured, openUserPayload, sealUserPayload } from '../account/crypto';
import { AccountError } from '../account/errors';
import { getAccountStore, MCP_PREFS_KEY, mcpTokenPk } from '../account/store';

export interface McpPrefs {
  enabled: boolean;
  tokenHash: string | null;
  createdAt: number | null;
  /** Absent for tokens created when the server stored only a hash. */
  encryptedToken?: string | null;
}

const TOKEN_PREFIX = 'pemcp_';

export function hashMcpToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function readPrefs(data: unknown): McpPrefs {
  const raw = (data ?? {}) as {
    enabled?: unknown;
    tokenHash?: unknown;
    createdAt?: unknown;
    encryptedToken?: unknown;
  };
  return {
    enabled: raw.enabled === true,
    tokenHash: typeof raw.tokenHash === 'string' && raw.tokenHash ? raw.tokenHash : null,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : null,
    ...(typeof raw.encryptedToken === 'string' && raw.encryptedToken
      ? { encryptedToken: raw.encryptedToken }
      : {}),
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
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  // Encrypt before replacing the old token, so a configuration error leaves it working.
  const encryptedToken = sealUserPayload(userId, { purpose: 'mcp', token });
  if (current.tokenHash) {
    await store.deleteLookup(mcpTokenPk(current.tokenHash), 'v1');
  }
  const tokenHash = hashMcpToken(token);
  await store.putLookup(mcpTokenPk(tokenHash), 'v1', { userId });
  const prefs = await writePrefs(userId, {
    enabled: true,
    tokenHash,
    createdAt: Date.now(),
    encryptedToken,
  });
  return { token, prefs };
}

export async function revealMcpToken(userId: string): Promise<string> {
  const prefs = await readMcpPrefs(userId);
  if (!prefs.tokenHash) throw new AccountError(404, 'not_found', 'There is no MCP token');
  if (!prefs.encryptedToken) {
    throw new AccountError(
      409,
      'invalid_request',
      'This older token cannot be shown again. Replace it to create a token you can show later'
    );
  }
  const saved = openUserPayload<{ purpose?: string; token?: string }>(userId, prefs.encryptedToken);
  if (
    saved?.purpose !== 'mcp' ||
    typeof saved.token !== 'string' ||
    hashMcpToken(saved.token) !== prefs.tokenHash
  ) {
    throw new AccountError(500, 'invalid_request', 'Stored secret is corrupt');
  }
  return saved.token;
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
  const doc = await store.getJsonDocument(userId, MCP_PREFS_KEY);
  const prefs = readPrefs(doc?.data);
  if (!prefs.enabled || prefs.tokenHash !== hash) {
    throw new AccountError(401, 'unauthorized', 'A valid MCP token is required');
  }
  // An older token becomes retrievable the next time its owner uses it.
  if (doc && !prefs.encryptedToken && isTokenEncryptionConfigured()) {
    try {
      await store.putJsonDocument(
        userId,
        MCP_PREFS_KEY,
        { ...prefs, encryptedToken: sealUserPayload(userId, { purpose: 'mcp', token }) },
        doc.version
      );
    } catch {
      // The token is still valid. A later request can try to save the encrypted copy again.
    }
  }
  return userId;
}
