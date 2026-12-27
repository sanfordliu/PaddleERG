import { AccountError } from '../account/errors';
import { MCP_TOOLS, callMcpTool } from './tools';

interface RpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

function rpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function rpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

export async function handleMcpRpc(userId: string, body: unknown): Promise<{ status: number; body: unknown }> {
  const request = (body ?? {}) as RpcRequest;
  if (request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    return { status: 400, body: rpcError(request.id, -32600, 'Invalid request') };
  }
  if (request.method === 'notifications/initialized' || request.method.startsWith('notifications/')) {
    return { status: 202, body: null };
  }
  try {
    if (request.method === 'initialize') {
      return {
        status: 200,
        body: rpcResult(request.id, {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: 'paddleerg', version: '1.0.0' },
        }),
      };
    }
    if (request.method === 'ping') {
      return { status: 200, body: rpcResult(request.id, {}) };
    }
    if (request.method === 'tools/list') {
      return { status: 200, body: rpcResult(request.id, { tools: MCP_TOOLS }) };
    }
    if (request.method === 'tools/call') {
      const params = (request.params ?? {}) as { name?: unknown; arguments?: unknown };
      if (typeof params.name !== 'string') {
        return { status: 200, body: rpcError(request.id, -32602, 'Tool name is required') };
      }
      const result = await callMcpTool(userId, params.name, params.arguments ?? {});
      return {
        status: 200,
        body: rpcResult(request.id, {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          structuredContent: result,
        }),
      };
    }
    return { status: 200, body: rpcError(request.id, -32601, 'Method not found') };
  } catch (error) {
    if (error instanceof AccountError) {
      return { status: 200, body: rpcError(request.id, -32000, error.message) };
    }
    throw error;
  }
}
