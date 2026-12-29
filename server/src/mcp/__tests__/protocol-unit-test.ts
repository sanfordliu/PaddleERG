import { AccountError } from '../../account/errors';
import { handleMcpRpc } from '../protocol';
import * as tools from '../tools';

describe('MCP JSON-RPC', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('rejects a body that is not JSON-RPC 2.0', async () => {
    const reply = await handleMcpRpc('user', { method: 'ping' });
    expect(reply.status).toBe(400);
    expect(reply.body).toMatchObject({ error: { code: -32600 } });
  });

  test('accepts notifications without a result body', async () => {
    expect(await handleMcpRpc('user', { jsonrpc: '2.0', method: 'notifications/initialized' })).toEqual({
      status: 202,
      body: null,
    });
  });

  test('initialize, ping, and tools/list', async () => {
    const init = await handleMcpRpc('user', { jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect(init.body).toMatchObject({ result: { serverInfo: { name: 'paddleerg' } } });
    const ping = await handleMcpRpc('user', { jsonrpc: '2.0', id: 2, method: 'ping' });
    expect(ping.body).toMatchObject({ result: {} });
    const listed = await handleMcpRpc('user', { jsonrpc: '2.0', id: 3, method: 'tools/list' });
    expect((listed.body as { result: { tools: unknown[] } }).result.tools.length).toBeGreaterThan(0);
  });

  test('tools/call requires a name and returns tool errors as RPC errors', async () => {
    const missing = await handleMcpRpc('user', {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {},
    });
    expect(missing.body).toMatchObject({ error: { code: -32602 } });

    jest.spyOn(tools, 'callMcpTool').mockRejectedValue(new AccountError(400, 'invalid_request', 'bad'));
    const failed = await handleMcpRpc('user', {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'read_goals' },
    });
    expect(failed.body).toMatchObject({ error: { code: -32000, message: 'bad' } });
  });

  test('unknown methods are reported', async () => {
    const reply = await handleMcpRpc('user', { jsonrpc: '2.0', id: 6, method: 'nope' });
    expect(reply.body).toMatchObject({ error: { code: -32601 } });
  });
});
