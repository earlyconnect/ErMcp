// The only place that talks to ErApi. The MCP server never touches the database and holds no secret: every call carries the token of the caller,
// so ErApi (mw_auth: JWT + CM_ApiToken, the company and the user come from the token, rate limits, the transaction log) decides what the caller may see.

const BASE_URL = (process.env.ER_API_BASE_URL ?? '').replace(/\/+$/, '');
const TIMEOUT_MS = 30000;
const MAX_CHARS = 400000; // a result goes into the context of the model: a huge one is cut (and says so)

export interface ErApiResult { ok: boolean; status: number; text: string }

export function erApiConfigured(): boolean { return BASE_URL !== ''; }

// path: one of the fixed paths of tools.ts (never a value of the caller)
export async function callErApi(path: string, body: unknown, token: string): Promise<ErApiResult> {
    if (!BASE_URL) return { ok: false, status: 500, text: JSON.stringify({ message: 'ER_API_BASE_URL is not set' }) };
    try {
        const resp = await fetch(BASE_URL + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify(body ?? {}),
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
        let text = await resp.text();
        if (text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS) + '\n[... the result was cut: ask for fewer rows (use the filters)]';
        return { ok: resp.ok, status: resp.status, text };
    } catch (err: any) {
        // the token is only in the header and is never logged
        const timeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        return { ok: false, status: 502, text: JSON.stringify({ message: timeout ? 'ErApi did not answer in time' : 'ErApi could not be reached' }) };
    }
}
