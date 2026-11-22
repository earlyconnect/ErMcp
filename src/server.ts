import express, { Request, Response, NextFunction } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { callErApi, erApiConfigured } from './erApi.js';
import { TOOLS } from './tools.js';

// EarlyRepair MCP server (Streamable HTTP, stateless). The AI tool of an ASC connects to POST /mcp with the header "Authorization: Bearer <ErApi token>"
// (the same token as for /api/ai: POST /api/auth/token/create of ErApi). The token is passed on to ErApi for every tool call: this server has no database, no secret and no user of its own,
// so a caller sees exactly what its own token sees in ErApi (its company, its rate limits).

const PORT = Number(process.env.PORT ?? 3100);
const ALLOWED_HOSTS = (process.env.MCP_ALLOWED_HOSTS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(s => s !== '');

// one server object per request (stateless): the token of the request is in the closure, so a token can never be used by another request
function createServer(token: string): McpServer {
    const server = new McpServer({ name: 'earlyrepair', version: '0.1.0' });
    for (const t of TOOLS) {
        server.registerTool(t.name, {
            title: t.title,
            description: t.description,
            inputSchema: t.shape,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
        }, async (args: Record<string, unknown>) => {
            const r = await callErApi(t.path, args, token);
            return { content: [{ type: 'text' as const, text: r.text }], isError: !r.ok };
        });
    }
    return server;
}

const app = express();
app.disable('x-powered-by');

// wrong host (DNS rebinding): only the configured host names (empty = any, local development only)
app.use((req: Request, res: Response, next: NextFunction) => {
    if (ALLOWED_HOSTS.length > 0 && !ALLOWED_HOSTS.includes((req.headers.host ?? '').split(':')[0].toLowerCase())) { res.status(403).json({ message: 'host not allowed' }); return; }
    next();
});

// no authentication, no ErApi call: only for the probe of the App Service
app.get('/healthz', (_req, res) => { res.json({ status: 'OK', erApiConfigured: erApiConfigured() }); });

app.use(express.json({ limit: '1mb' }));

app.post('/mcp', async (req: Request, res: Response) => {
    const token = (req.headers.authorization ?? '').match(/^Bearer\s+(\S+)$/i)?.[1] ?? '';
    if (!token) {
        res.status(401).set('WWW-Authenticate', 'Bearer').json({ jsonrpc: '2.0', error: { code: -32001, message: 'not authorized: send the ErApi token as "Authorization: Bearer <token>"' }, id: null });
        return;
    }
    const server = createServer(token);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined }); // stateless
    res.on('close', () => { void transport.close(); void server.close(); });
    try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
    } catch (err) {
        console.error('mcp request failed', (err as Error)?.message);
        if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'internal server error' }, id: null });
    }
});

// stateless: no SSE stream and no session to close
const notAllowed = (_req: Request, res: Response) => { res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'method not allowed' }, id: null }); };
app.get('/mcp', notAllowed);
app.delete('/mcp', notAllowed);

app.listen(PORT, () => { console.log(`earlyrepair mcp listening on ${PORT}`); });
