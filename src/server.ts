import express, { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { callErApi, checkToken, ER_API_ORIGIN } from './erApi.js';
import { INSTRUCTIONS, TOOLS } from './tools.js';

// EarlyRepair MCP server (Streamable HTTP, stateless). The AI tool of an ASC calls POST /mcp with its ErApi token, which is passed on to ErApi (see README.md).

const PORT = Number(process.env.PORT ?? 3100);
const ALLOWED_HOSTS = (process.env.MCP_ALLOWED_HOSTS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
// OAuth (2026-12-11): this server is the protected resource; ErApi is the authorization server that gives the tokens (login page, refresh).
const PUBLIC_URL = (process.env.MCP_PUBLIC_URL ?? 'https://mcp.earlyrepair.com').trim().replace(/\/+$/, '');
const OAUTH_ISSUER = (process.env.OAUTH_ISSUER ?? ER_API_ORIGIN).trim().replace(/\/+$/, '');
const RESOURCE_METADATA_URL = `${PUBLIC_URL}/.well-known/oauth-protected-resource/mcp`;

const rpcError = (res: Response, status: number, code: number, message: string) => { res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null }); };

const UNKNOWN_RESULT = {
    read: '',
    write: '\n[It is not known whether the change was saved. Read the current data before you try again.]',
    sms: '\n[It is not known whether the SMS was sent. Look for it with get_chat, and do not send it again without asking the user, even if it is not there.]'
};

// one server object per request: the token of the request is in the closure, so a token can never be used by another request
function createServer(token: string): McpServer {
    const server = new McpServer({ name: 'earlyrepair', version: '0.8.0' }, { instructions: INSTRUCTIONS });
    for (const t of TOOLS) {
        const read = t.effect === 'read';
        server.registerTool(t.name, {
            title: t.title,
            description: t.description,
            inputSchema: t.shape,
            // the hints tell the AI client to ask the user before a call that is not a read
            annotations: { readOnlyHint: read, destructiveHint: !read, idempotentHint: read, openWorldHint: !read }
        }, async (args: Record<string, unknown>) => {
            const r = await callErApi(t.path, t.arrayBody ? args[t.arrayBody] : args, token);
            // a timeout or a server error does not say whether the call was done: a repeated call could do it twice
            const note = r.status >= 500 ? UNKNOWN_RESULT[t.effect] : '';
            return { content: [{ type: 'text' as const, text: r.text + note }], isError: r.status < 200 || r.status >= 300 };
        });
    }
    return server;
}

const app = express();
app.disable('x-powered-by');

// wrong host (DNS rebinding): only the configured host names (empty = any, local development only)
app.use((req, res, next) => {
    if (ALLOWED_HOSTS.length > 0 && !ALLOWED_HOSTS.includes((req.headers.host ?? '').split(':')[0].toLowerCase())) { res.status(403).json({ message: 'host not allowed' }); return; }
    next();
});

// the probe of the App Service: no authentication, no ErApi call
app.get('/healthz', (_req, res) => { res.json({ status: 'OK' }); });

// RFC 9728 protected resource metadata: tells an MCP client (claude.ai connector) where to log in. Both the path form (/mcp) and the root form are served.
const resourceMetadata = (_req: Request, res: Response) => {
    res.set('Cache-Control', 'public, max-age=3600');
    res.json({
        resource: `${PUBLIC_URL}/mcp`,
        authorization_servers: [OAUTH_ISSUER],
        bearer_methods_supported: ['header'],
        resource_name: 'EarlyRepair'
    });
};
app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], resourceMetadata);

// 401 with the place of the metadata (MCP authorization, RFC 9728 5.1): the client starts the OAuth login, or refreshes its token on invalid_token
const unauthorized = (res: Response, invalidToken: boolean) => {
    res.set('WWW-Authenticate', `Bearer resource_metadata="${RESOURCE_METADATA_URL}"` + (invalidToken ? ', error="invalid_token", error_description="the token is expired or revoked"' : ''));
    rpcError(res, 401, -32001, invalidToken ? 'not authorized: the token is expired or revoked' : 'not authorized: log in (OAuth) or send the ErApi token as "Authorization: Bearer <token>"');
};

app.post('/mcp', express.json({ limit: '1mb' }), async (req: Request, res: Response) => {
    const token = (req.headers.authorization ?? '').match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) { unauthorized(res, false); return; }
    // 2026-12-11: the token is checked before the request is served, so an expired one gets an HTTP 401 (the client refreshes it) and not only a tool error.
    // ErApi still checks it again on every tool call; this check only gives the right answer to the client.
    const valid = await checkToken(token);
    if (valid === 'invalid') { unauthorized(res, true); return; }
    if (valid === 'error') { rpcError(res, 503, -32603, 'ErApi could not check the token: try again'); return; }
    const server = createServer(token);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined }); // stateless
    res.on('close', () => { void server.close(); }); // closes the transport too
    try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
    } catch (err) {
        console.error('mcp request failed', (err as Error)?.message);
        if (!res.headersSent) rpcError(res, 500, -32603, 'internal server error');
    }
});

// stateless: no SSE stream and no session to close (MCP clients expect a 405 here, not a 404)
app.all('/mcp', (_req, res) => { res.set('Allow', 'POST'); rpcError(res, 405, -32000, 'method not allowed'); });

app.listen(PORT, () => { console.log(`earlyrepair mcp listening on ${PORT}`); });
