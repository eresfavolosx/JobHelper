#!/usr/bin/env node
/**
 * Streamable HTTP MCP wrapper for NovuJobs (JobHelper) on Synology NAS / Dockge.
 * Fail-closed Bearer token auth using NOVUJOBS_MCP_BEARER_TOKEN.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS, handleToolCall } from './server.js';

const MAX_BODY_BYTES = 1024 * 1024;

export function isAuthorized(authHeader, expectedToken = process.env.NOVUJOBS_MCP_BEARER_TOKEN || '') {
    const token = String(expectedToken || '').trim();
    if (!token) return false; // Fail-closed: never serve /mcp without a configured bearer token
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return false;
    const provided = authHeader.slice(7).trim();
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(token, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function handleHttpMcpRequest(payload) {
    const method = payload?.method;
    const id = payload?.id;

    if (method === 'initialize') {
        return {
            status: 200,
            body: {
                jsonrpc: '2.0',
                id,
                result: {
                    protocolVersion: '2024-11-05',
                    capabilities: { tools: {} },
                    serverInfo: { name: 'novujobs-mcp-server', version: '1.0.0' }
                }
            }
        };
    }

    if (method === 'notifications/initialized') {
        return { status: 202, body: null };
    }

    if (method === 'ping') {
        return { status: 200, body: { jsonrpc: '2.0', id, result: {} } };
    }

    if (method === 'tools/list') {
        return { status: 200, body: { jsonrpc: '2.0', id, result: { tools: TOOLS } } };
    }

    if (method === 'tools/call') {
        const toolName = payload?.params?.name;
        const toolArgs = payload?.params?.arguments || {};
        try {
            const result = await handleToolCall(toolName, toolArgs);
            return {
                status: 200,
                body: {
                    jsonrpc: '2.0',
                    id,
                    result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
                }
            };
        } catch (err) {
            return {
                status: 200,
                body: {
                    jsonrpc: '2.0',
                    id,
                    result: { content: [{ type: 'text', text: `Error executing ${toolName}: ${err.message}` }], isError: true }
                }
            };
        }
    }

    return {
        status: 200,
        body: { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
    };
}

function sendJson(res, status, body) {
    const raw = body === null ? '' : JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
    });
    res.end(raw);
}

export function createHttpServer() {
    return http.createServer(async (req, res) => {
        if (req.method === 'GET' && req.url === '/health') {
            sendJson(res, 200, { status: 'ok', service: 'novujobs-mcp', tools: TOOLS.length });
            return;
        }
        if (req.method !== 'POST' || req.url !== '/mcp') {
            sendJson(res, 404, { error: 'Not found' });
            return;
        }
        if (!isAuthorized(req.headers.authorization)) {
            sendJson(res, 401, { error: 'Unauthorized' });
            return;
        }

        let size = 0;
        const chunks = [];
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size <= MAX_BODY_BYTES) chunks.push(chunk);
        });
        req.on('end', async () => {
            if (size > MAX_BODY_BYTES) {
                sendJson(res, 413, { error: 'Payload too large' });
                return;
            }
            let payload;
            try {
                payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch {
                sendJson(res, 400, { error: 'Invalid JSON' });
                return;
            }
            const { status, body } = await handleHttpMcpRequest(payload);
            sendJson(res, status, body);
        });
    });
}

const isDirectRun = Boolean(process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)));
if (isDirectRun) {
    const port = Number(process.env.PORT || 8090);
    const host = process.env.HOST || '0.0.0.0';
    createHttpServer().listen(port, host, () => {
        console.error(`[NovuJobs-MCP] HTTP server listening on ${host}:${port}`);
    });
}
