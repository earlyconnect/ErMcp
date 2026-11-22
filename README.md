# ErMcp (earlyrepair_mcp)

MCP server (Model Context Protocol, Streamable HTTP, stateless) of EarlyRepair. The AI tool of an ASC connects to it and reads the data of its own company
through the AI endpoints of ErApi (`/api/ai/*`, see `../ErApi/src/routes/ai`).

## How it is secured

- This server has **no database, no secret and no user of its own**. It only forwards each tool call to ErApi with the token of the caller
  (`Authorization: Bearer <token>`). ErApi checks the token (JWT + `CM_ApiToken`), takes the company and the user from it, applies the rate limits (`aiRead`)
  and writes the transaction log. A caller sees exactly what its own token sees.
- The company and the user are never tool inputs (unknown fields such as `CompanyId` are dropped).
- Only READ endpoints are exposed (11 tools, all `readOnlyHint`). The write endpoints of `/api/ai` (`SetTicketComment`, `SetRepairLogAdd`, `SendChat`, ...) are NOT exposed yet.
  Add them later one by one, each with its own review (a person has to approve what an AI writes).
- The paths are fixed in `src/tools.ts`; no path or URL comes from the caller.
- `MCP_ALLOWED_HOSTS` limits the Host header (set it to the host name of the App Service).

## Tools (src/tools.ts)

`get_ticket`, `get_ticket_part`, `get_repair_log`, `get_repair_status`, `get_part_status`, `get_time_slot`, `get_product_category`, `get_technician_list`,
`get_available_schedule_by_tech`, `get_chat`, `get_ss_ticket`. The input schemas follow the Joi schemas of `ErApi/src/controllers/ai.controller.ts`:
when a field is added there, add it in `tools.ts` too.

## Settings (names only; values in the App Service settings or a git-ignored `.env_dev`)

| Name | Meaning |
|---|---|
| `PORT` | port (Azure sets it) |
| `ER_API_BASE_URL` | base URL of ErApi, no trailing slash (required) |
| `MCP_ALLOWED_HOSTS` | accepted Host names, comma separated |

## Run and test

```
npm install
npm run build
npm run dev          # builds and starts with .env_dev
npm run inspect      # MCP Inspector: connect to http://localhost:3100/mcp (Streamable HTTP) and add the header Authorization: Bearer <token>
```

Health probe (no authentication, no call to ErApi): `GET /healthz`.

## Azure App Service (Linux, Node 22)

1. Create the App Service (separate from `er-api`), HTTPS only, minimum TLS 1.2.
2. Application settings: `ER_API_BASE_URL`, `MCP_ALLOWED_HOSTS`. Startup command: `npm start` (the build runs before the deploy: `npm ci && npm run build`).
3. Health check path: `/healthz`.
4. Do not put a token in a setting: every caller sends its own.

## Connect a client

The ASC gets a token from ErApi (`POST /api/auth/token/create`) and configures its AI tool with the URL `https://<app>/mcp` and the header `Authorization: Bearer <token>`.
Claude Code example: `claude mcp add --transport http earlyrepair https://<app>/mcp --header "Authorization: Bearer <token>"`.
