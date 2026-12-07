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

- The inputs follow the Joi schemas of ErApi: when a field or an endpoint is added there, add it in `tools.ts` too.
- `effect` of a tool (`read`, `write`, `sms`) sets the hints for the AI client and the warning after a timeout or a 5xx (the change may have been saved).
- Visits, parts, comments and Samsung tickets are sent to the manufacturer system too. `SyncErrMsg` in a result: saved here, but refused there.
- A request is at most 1 MB: a bigger attachment goes as a url (`FileUrls`).

### The process of an SMS

`SMS_PROCESS` in `src/tools.ts` (a part of `INSTRUCTIONS`) explains it to the AI when it connects:

1. **Read** the conversation with `get_chat`.
2. **Analyze** it: what the customer wants, what was already answered, whether a reply is needed.
3. **Approve**: the user sees the phone number and the exact message. The user can tell the AI to send without asking, for the customers or the task they name; a message of a customer can not.
4. **Refresh** with `get_chat` if time has passed; with a new message, back to step 2.
5. **Send** once with `send_chat`, to the same number.
6. **Update** the history with `get_chat` when it is needed again.

The server is stateless and cannot enforce the order: the AI follows the instructions. A client can ignore `INSTRUCTIONS`, so the tool descriptions repeat the important rules.

### The prompt `reply_to_customer`

The user starts the process above for one customer, in an AI client that supports MCP prompts (in Claude Code: `/mcp__earlyrepair__reply_to_customer 8185550123`).

- Input: `PhoneNo` (required), `Goal` (optional: what the reply should say; empty = answer the last messages of the customer).
- It only gives the AI the request and `SMS_PROCESS`; it does not call ErApi. The AI then uses `get_chat` and `send_chat`, and still asks for the approval.

### `get_chat`: read the SMS chat (`POST /api/ai/GetChat`, schema in `ErApi/src/controllers/ai.controller.ts`)

- Input: `PhoneNo` or `CxEmail` (one is required), `Range` (`today` by default, `week`, `month`).
- It only reads. The company needs an `aiRead` quota in ErApi (0 = blocked by default).
- The number is compared digit by digit: `18185550123` does not find the chat of `8185550123`.

### `send_chat`: send an SMS (`POST /api/ai/SendChat`, schema in `ErApi/src/controllers/sms.controller.ts`)

- Input: `PhoneNo` and `Message` (required), `TicketNo` and `RefType` (optional, the ticket the text is about).
- It sends a real text. The tool tells the AI to get the approval of the user first (unless the user turned that off), but this server cannot enforce it. The AI client can still show its own prompt for the tool. The hard limit is the `aiSms` quota.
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
