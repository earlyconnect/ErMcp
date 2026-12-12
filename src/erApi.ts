import { createHash } from 'node:crypto';

// The only place that talks to ErApi. Every call carries the token of the caller, so ErApi decides what the caller may do.

const BASE_URL = (process.env.ER_API_BASE_URL ?? '').replace(/\/+$/, '');
if (!BASE_URL) throw new Error('ER_API_BASE_URL is not set');

const TIMEOUT_MS = 30000;
const MAX_CHARS = 400000; // a result goes into the context of the model: a huge one is cut (and says so)

export const ER_API_ORIGIN = new URL(BASE_URL).origin;

// 2026-12-11: is the token valid now (ErApi /api/auth/token/check: signature, expiry, not revoked)? 'invalid' = ErApi answered 401; 'error' = ErApi could not say.
// A valid answer is kept for a minute (by the SHA-256 of the token, never the token), and never past the expiry written in the token.
const checked = new Map<string, number>(); // sha256 of the token -> valid until (ms)
export async function checkToken(token: string): Promise<'ok' | 'invalid' | 'error'> {
    const key = createHash('sha256').update(token).digest('hex');
    const until = checked.get(key);
    if (until && until > Date.now()) return 'ok';
    try {
        const resp = await fetch(BASE_URL + '/api/auth/token/check', {
            method: 'POST', headers: { 'Authorization': 'Bearer ' + token }, signal: AbortSignal.timeout(10000)
        });
        if (resp.status === 401) { checked.delete(key); return 'invalid'; }
        if (!resp.ok) return 'error';
        if (checked.size > 5000) checked.clear();
        checked.set(key, Math.min(Date.now() + 60000, jwtExpiry(token)));
        return 'ok';
    } catch {
        return 'error';
    }
}

// the exp of a JWT in ms, read without checking the signature: used only to keep a valid answer of ErApi no longer than the token lives
function jwtExpiry(token: string): number {
    try {
        const exp = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')).exp;
        return typeof exp === 'number' ? exp * 1000 : Date.now() + 60000;
    } catch {
        return Date.now() + 60000;
    }
}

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
