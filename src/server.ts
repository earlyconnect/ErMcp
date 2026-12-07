import express, { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { callErApi } from './erApi.js';
import { INSTRUCTIONS, REPLY_PROMPT, TOOLS } from './tools.js';

// EarlyRepair MCP server (Streamable HTTP, stateless). The AI tool of an ASC calls POST /mcp with its ErApi token, which is passed on to ErApi (see README.md).

const PORT = Number(process.env.PORT ?? 3100);
const ALLOWED_HOSTS = (process.env.MCP_ALLOWED_HOSTS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

const rpcError = (res: Response, status: number, code: number, message: string) => { res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null }); };

const UNKNOWN_RESULT = {
    read: '',
    write: '\n[It is not known whether the change was saved. Read the current data before you try again.]',
    sms: '\n[It is not known whether the SMS was sent. Look for it with get_chat, and do not send it again without asking the user, even if it is not there.]'
};

// one server object per request: the token of the request is in the closure, so a token can never be used by another request
function createServer(token: string): McpServer {
    const server = new McpServer({ name: 'earlyrepair', version: '0.5.0' }, { instructions: INSTRUCTIONS });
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
    server.registerPrompt(REPLY_PROMPT.name, { title: REPLY_PROMPT.title, description: REPLY_PROMPT.description, argsSchema: REPLY_PROMPT.shape },
        ({ PhoneNo, Goal }) => ({ messages: [{ role: 'user', content: { type: 'text', text: REPLY_PROMPT.text(PhoneNo, Goal) } }] }));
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

app.post('/mcp', express.json({ limit: '1mb' }), async (req: Request, res: Response) => {
    const token = (req.headers.authorization ?? '').match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) {
        res.set('WWW-Authenticate', 'Bearer');
        rpcError(res, 401, -32001, 'not authorized: send the ErApi token as "Authorization: Bearer <token>"');
        return;
    }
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
