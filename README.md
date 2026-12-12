# ErMcp (earlyrepair_mcp)

MCP server (Streamable HTTP, stateless) of EarlyRepair. The AI tool of an ASC connects to it, and reads and changes the tickets and sends the SMS of its own company
through the AI endpoints of ErApi (`/api/ai/*`, see `../ErApi/src/routes/ai`).

## How it is secured

- This server has **no database, no secret and no user of its own**. It forwards each tool call to ErApi with the token of the caller.
  ErApi checks the token, takes the company and the user from it, applies the rate limits and writes the transaction log.
- The company and the user are never tool inputs (unknown fields such as `CompanyId` are dropped), and no path or URL comes from the caller.
- All endpoints of `/api/ai` are exposed, also the ones that change data. The tools tell the AI that the user must approve a change, and they are marked as not read only, so that the AI client asks.
  This server cannot enforce that. The hard limit is in ErApi: the quotas `aiRead`, `aiWrite` and `aiSms` of the token or the company (0 = blocked by default). For an AI that only reads, give only `aiRead`.

## Tools (src/tools.ts)

| Quota | Tools |
|---|---|
| `aiRead` | `get_ticket`, `get_ss_ticket` (*), `get_repair_log`, `get_ticket_part`, `get_technician_list`, `get_avail_schedule_by_tech`, `get_repair_status`, `get_part_status`, `get_part_dist`, `get_ticket_action`, `get_time_slot`, `get_product_category`, `get_chat` |
| `aiWrite` | `set_repair_log_add`, `set_repair_log_update`, `set_ticket_comment`, `set_ticket_extra_triage_note`, `set_ticket_part_add`, `set_ticket_part_delete`, `set_attachment_add`, `set_er_ticket_create`, `set_er_ticket_update_all`, `set_ss_ticket` |
| `aiSms` | `send_chat` |

(*) `get_ss_ticket` is marked as a change: it acknowledges a new ticket (ST010) at Samsung.

- The inputs follow the Joi schemas of ErApi: when a field or an endpoint is added there, add it in `tools.ts` too. `npm test` finds the differences.
  Some fields of ErApi are left out on purpose, because they are old names or always have the same value: see `notExposed` in `test/tools.test.mjs`.
- `effect` of a tool (`read`, `write`, `sms`) sets the hints for the AI client and the warning after a timeout or a 5xx (the change may have been saved).
- Changes of the current visit (not for LG and ER), and new or deleted parts of Samsung tickets, are sent to the manufacturer system first: refused there = 400 and nothing is saved
  (a delete keeps only what Samsung already deleted in that call). No result has `SyncErrMsg` any more.
- A request is at most 1 MB: a new file of `set_attachment_add` can have about 700 KB. `FileUrls` takes only files that are already in the EarlyRepair storage of the company.

### Instructions

`INSTRUCTIONS` in `src/tools.ts` is for general instructions, for example how to use the tools together. It is sent to the AI when it connects. It is empty now.
A client can ignore it, so the important rules of a tool belong in its description.

ErApi compares a phone number digit by digit: `18185550123` does not find the chat of `8185550123`.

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
npm test             # builds and runs the scenarios of all tools
npm run inspect      # MCP Inspector: connect to http://localhost:3100/mcp (Streamable HTTP) and add the header Authorization: Bearer <token>
```

`npm test` calls every tool through this server and the real routes, controllers, services and models of ErApi. It needs the source of ErApi with its `node_modules`
in `../earlyrepair-api-ts` (or in `ER_API_SRC`). The database, the manufacturer systems, the storage and the SMS are stubs: nothing is changed or sent, and the SQL is not executed.

## Azure App Service (Linux, Node 22)

1. Create the App Service (separate from `er-api`), HTTPS only, minimum TLS 1.2, and add the settings above.
2. Add the setting `SCM_DO_BUILD_DURING_DEPLOYMENT` = `true`: Azure installs the packages and builds. Do not set `NODE_ENV=production` (the build needs the devDependencies). Startup command: `npm start`.
   Deploy with the Azure App Service extension of VS Code (`Deploy to Web App...`). `.vscode/settings.json` keeps `.env*`, `dist`, `node_modules` and `test` out of the upload.
3. Health check path: `/healthz`.

## OAuth (claude.ai connector), 2026-12-11

- This server is the protected resource: `/.well-known/oauth-protected-resource` (and `.../mcp`) names ErApi (`https://api.earlyrepair.com`) as the authorization server,
  and a request without a valid token gets `401` with `WWW-Authenticate: Bearer resource_metadata=...` (`error="invalid_token"` when ErApi refuses the token, so the client refreshes it).
- Every request is checked with ErApi `POST /api/auth/token/check` first (a valid answer is kept one minute, by the SHA-256 of the token).
- ErApi does the login (`/oauth/authorize`: login name, password and MFA passcode of ErWeb, users of the client's company only) and the tokens (`/oauth/token`: code + PKCE S256, refresh tokens of 30 days, rotated). See ErApi `src/services/oauth.service.ts` and `sql/CM_OAuthGrant.sql`.
- claude.ai: Settings > Connectors > Add custom connector, URL `https://mcp.earlyrepair.com/mcp`, Advanced settings: OAuth Client ID / Client Secret = the ErApi client id / secret of the company (CM_Company.ApiClientId).

## Connect a client

The ASC gets a token from ErApi (`POST /api/auth/token/create`) and configures its AI tool with the URL `https://<app>/mcp` and the header `Authorization: Bearer <token>`.
Claude Code example: `claude mcp add --transport http earlyrepair https://<app>/mcp --header "Authorization: Bearer <token>"`.
