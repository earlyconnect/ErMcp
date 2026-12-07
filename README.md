# ErMcp (earlyrepair_mcp)

MCP server (Streamable HTTP, stateless) of EarlyRepair. The AI tool of an ASC connects to it and sends SMS to the customers of its own company
through the AI endpoints of ErApi (`/api/ai/*`, see `../ErApi/src/routes/ai`).

## How it is secured

- This server has **no database, no secret and no user of its own**. It forwards each tool call to ErApi with the token of the caller.
  ErApi checks the token, takes the company and the user from it, applies the rate limits and writes the transaction log.
- The company and the user are never tool inputs (unknown fields such as `CompanyId` are dropped), and no path or URL comes from the caller.
- Only the endpoints in `src/tools.ts` are exposed. Add others one by one, each write endpoint with its own review (a person has to approve what an AI writes).

## Tools (src/tools.ts)

The inputs follow the Joi schemas of ErApi: when a field is added there, add it in `tools.ts` too.

### `send_chat`: send an SMS (`POST /api/ai/SendChat`, schema in `ErApi/src/controllers/sms.controller.ts`)

- Input: `PhoneNo` and `Message` (required), `TicketNo` and `RefType` (optional, the ticket the text is about).
- It sends a real text. The tool tells the AI to get the approval of the user first, but only the AI client can ask for it; this server cannot enforce it.
- The company needs an `aiSms` quota in ErApi (0 = blocked by default). Without it the answer is 429.
- After a timeout or a 5xx the result says that the text may have been sent, so that the AI does not send it twice.

## Settings (App Service settings, or a git-ignored `.env_dev`)

| Name | Meaning |
|---|---|
| `ER_API_BASE_URL` | base URL of ErApi without `/api`, for example `http://localhost:8080` (required: the server does not start without it) |
| `MCP_ALLOWED_HOSTS` | accepted Host names, comma separated: the host name of the App Service (empty = any, local development only) |
| `PORT` | port (Azure sets it; default 3100) |

Do not put a token in a setting: every caller sends its own.

## Run and test

```
npm install
npm run dev          # builds and starts with .env_dev
npm run inspect      # MCP Inspector: connect to http://localhost:3100/mcp (Streamable HTTP) and add the header Authorization: Bearer <token>
```

## Azure App Service (Linux, Node 22)

1. Create the App Service (separate from `er-api`), HTTPS only, minimum TLS 1.2, and add the settings above.
2. Build before the deploy (`npm ci && npm run build`). Startup command: `npm start`.
3. Health check path: `/healthz`.

## Connect a client

The ASC gets a token from ErApi (`POST /api/auth/token/create`) and configures its AI tool with the URL `https://<app>/mcp` and the header `Authorization: Bearer <token>`.
Claude Code example: `claude mcp add --transport http earlyrepair https://<app>/mcp --header "Authorization: Bearer <token>"`.
