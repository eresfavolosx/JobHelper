import test from 'node:test';
import assert from 'node:assert/strict';
import { isAuthorized, handleHttpMcpRequest } from './http-server.mjs';

test('novujobs HTTP MCP fails closed without valid bearer token', () => {
    assert.equal(isAuthorized('Bearer any', ''), false);
    assert.equal(isAuthorized('', 'secret-123'), false);
    assert.equal(isAuthorized('Bearer wrong', 'secret-123'), false);
    assert.equal(isAuthorized('Bearer secret-123', 'secret-123'), true);
});

test('novujobs HTTP MCP handles initialize, ping, and tools/list', async () => {
    const init = await handleHttpMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    assert.equal(init.status, 200);
    assert.equal(init.body.result.serverInfo.name, 'novujobs-mcp-server');

    const ping = await handleHttpMcpRequest({ jsonrpc: '2.0', id: 2, method: 'ping' });
    assert.equal(ping.status, 200);

    const list = await handleHttpMcpRequest({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    assert.equal(list.status, 200);
    assert.ok(list.body.result.tools.some((t) => t.name === 'novujobs_get_pipeline_summary'));
});
