// The only place that talks to ErApi. Every call carries the token of the caller, so ErApi decides what the caller may do.

const BASE_URL = (process.env.ER_API_BASE_URL ?? '').replace(/\/+$/, '');
if (!BASE_URL) throw new Error('ER_API_BASE_URL is not set');

const TIMEOUT_MS = 30000;
const MAX_CHARS = 400000; // a result goes into the context of the model: a huge one is cut (and says so)

// path: one of the fixed paths of tools.ts (never a value of the caller)
export async function callErApi(path: string, body: unknown, token: string): Promise<{ status: number; text: string }> {
    try {
        const resp = await fetch(BASE_URL + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
        let text = await resp.text();
        if (text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS) + '\n[... the result was cut: ask for fewer rows (use the filters)]';
        return { status: resp.status, text };
    } catch (err) {
        const timeout = (err as Error)?.name === 'TimeoutError';
        return { status: 502, text: JSON.stringify({ message: timeout ? 'ErApi did not answer in time' : 'ErApi could not be reached' }) };
    }
}
