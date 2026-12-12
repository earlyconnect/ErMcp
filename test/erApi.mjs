// ErApi for the tests: the real routes, controllers (Joi), services and models of the ErApi source, without a database and without a network.
//   - the .ts files of ErApi are read from its folder and transpiled in memory: nothing is written there, and its .env files are not read
//   - replaced: the database, the authentication, the quotas, Samsung / ServicePower / NSA / ServiceBench, the SMS providers, the address check, the file storage
//   - a query is answered by world.db[<function of the model>](<parameters of the query>): a list of rows, or { rowsAffected: [..] }.
//     So the SQL text is built for real but not executed: a rule that is only in the SQL is checked by looking at the text (world.sql)
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const root = path.resolve(process.env.ER_API_SRC ?? fileURLToPath(new URL('../../earlyrepair-api-ts', import.meta.url)));
if (!fs.existsSync(path.join(root, 'src/routes/ai/ai.route.ts'))) throw new Error(`ErApi is not in ${root}: set ER_API_SRC to its folder`);
if (!fs.existsSync(path.join(root, 'node_modules/joi'))) throw new Error(`run npm install in ${root} first`);
const erRequire = createRequire(path.join(root, 'package.json'));

const current = new AsyncLocalStorage(); // the function of the model that is running

export const world = {};
export const resetWorld = () => Object.assign(world, {
    db: {},             // the answers of the database
    calls: [],          // { fn, p: parameters, sql } of each query
    external: [],       // { to, args } of each call that would leave ErApi
    answer: {},         // the answer of an external system, for example answer['N2.UpdateSO'] = { code: '9', message: 'no' }
    seq: 9000,
    errors: [],         // what ErApi logged as an error
    schema: undefined,  // the first Joi schema of the call
    last: undefined     // { path, status, tier } of the last call
});
resetWorld();

const external = (to, normal) => async (...args) => {
    world.external.push({ to, args });
    const a = to in world.answer ? world.answer[to] : normal;
    if (a instanceof Error) throw a;
    return a;
};

class FakeRequest {
    p = {};
    input(name, type, value) { this.p[name] = value; return this; }
    output() { return this; }
    async execute() { return { output: { NextSeq: ++world.seq } }; }
    async query(sql) {
        const fn = current.getStore() ?? '(log)';
        if (fn !== '(log)') world.calls.push({ fn, p: this.p, sql });
        const a = await world.db[fn]?.(this.p, sql);
        if (Array.isArray(a)) return { recordset: a, rowsAffected: [a.length] };
        return { recordset: [], rowsAffected: fn.startsWith('set') ? [1, 1, 1] : [0], ...a };
    }
}
const pool = { request: () => new FakeRequest(), transaction: () => ({ begin: async () => {}, commit: async () => { world.calls.push({ fn: 'commit' }); }, rollback: async () => { world.calls.push({ fn: 'rollback' }); } }) };

// what the stub modules below export
const server = (name, functions) => class {
    constructor() { for (const [fn, normal] of Object.entries(functions)) this[fn] = external(`${name}.${fn}`, normal); }
    async init() { return world.answer[`${name}.init`] === null ? null : this; }
};
globalThis.__erApiTest = {
    db: { getPoolEConnect01: async () => pool, getPoolEConnect03: async () => pool },
    Request: FakeRequest,
    model: functions => Object.fromEntries(Object.entries(functions).map(([name, fn]) => [name, (...args) => current.run(name, () => fn(...args))])),
    logger: { info() {}, warn() {}, debug() {}, error: e => { world.errors.push(e?.message ?? String(e)); } },
    auth: { enforceAuthentication: async (_req, res, next) => { res.locals.user = { CompanyId: 7, UserId: '8' }; next(); } },
    rateLimit: { aiIp: (_req, _res, next) => next(), company: tier => (_req, res, next) => { res.setHeader('x-tier', tier); next(); } },
    N2Server: server('N2', { UpdateSO: { code: '0' }, DeleteSOPart: { code: '0' }, CreateInquiryResolution: {} }),
    SpServer: server('SP', { SetRepairLogSchedule: '', SetRepairLogComplete: '' }),
    NsaServer: server('NSA', { SetTicketSchedule: '' }),
    SbServer: server('SB', { SetTicketSchedule: '', SetTicketSubStatus: '' }),
    EcApiServer: server('EC', { CheckValidAddress: {} }),
    sms: { sendMsgByTwilio: external('SMS', 'OK'), sendMsgByOpenPhone: external('SMS', 'sent'), SendMsgByRingCentralAsync: external('SMS', 'OK') },
    pusher: { create: () => ({ trigger: async () => {} }) },
    ContainerClient: class {
        constructor(url) { this.url = url; }
        async createIfNotExists() {}
        getBlockBlobClient(name) { return { url: `${this.url}/${name}`, exists: async () => false, uploadData: external('storage', {}) }; }
    }
};
const T = 'globalThis.__erApiTest';
const stubs = {
    'src/config/db_mssql.ts': `export default ${T}.db;`,
    'src/config/logger.ts': `export default ${T}.logger;`,
    'src/middlewares/mw_auth.ts': `export default ${T}.auth;`,
    'src/middlewares/mw_rateLimit.ts': `export default ${T}.rateLimit;`,
    'src/util/ErCommonPusher.ts': `export default ${T}.pusher;`,
    'src/util/SMSUtil.ts': `export default ${T}.sms;`,
    'src/util/setting.util.ts': `export const requiredSetting = name => name === 'StorageAccountName' ? 'teststorage' : 'test'; export default { requiredSetting };`,
    ...Object.fromEntries(['N2Server', 'SpServer', 'NsaServer', 'SbServer', 'EcApiServer'].map(n => [`src/lib/${n}.ts`, `export const ${n} = ${T}.${n};`]))
};
const packages = {
    '@azure/storage-blob': `export const ContainerClient = ${T}.ContainerClient; export class StorageSharedKeyCredential {}`,
    axios: `const no = () => { throw new Error('the tests have no network'); }; export default { get: no, post: no, request: no };`
};

registerHooks({
    resolve(specifier, context, next) {
        if (!context.parentURL?.startsWith('file:')) return next(specifier, context);
        const parent = fileURLToPath(context.parentURL);
        if (!parent.startsWith(root + path.sep) || parent.includes('node_modules')) return next(specifier, context);
        if (specifier.startsWith('.')) return { url: pathToFileURL(path.resolve(path.dirname(parent), specifier.replace(/\.js$/, '.ts'))).href, format: 'module', shortCircuit: true };
        if (specifier in packages) return { url: 'erapitest:' + specifier, format: 'module', shortCircuit: true };
        return next(specifier, context);
    },
    load(url, context, next) {
        if (url.startsWith('erapitest:')) return { format: 'module', source: packages[url.slice(10)], shortCircuit: true };
        if (!url.startsWith('file:') || !url.endsWith('.ts')) return next(url, context);
        const file = path.relative(root, fileURLToPath(url)).replaceAll('\\', '/');
        if (file.startsWith('..')) return next(url, context);
        let source = stubs[file] ?? ts.transpileModule(fs.readFileSync(fileURLToPath(url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
        // each function of a model runs with its name, so that FakeRequest knows which query it is
        if (file.startsWith('src/models/')) source = source.replace(/export default (\{[\s\S]*?\});/, `export default ${T}.model($1);`);
        return { format: 'module', source, shortCircuit: true };
    }
});

// the mssql package: only its Request is replaced (a request of a transaction)
erRequire('mssql').Request = FakeRequest;

// the first Joi schema that checks a body (Joi also uses validate itself, without stripUnknown): its fields are compared with the fields of the tool
for (const type of ['object', 'array']) {   // each type has its own prototype
    let proto = erRequire('joi')[type]();
    while (!Object.hasOwn(proto, 'validate')) proto = Object.getPrototypeOf(proto);
    const validate = proto.validate;
    proto.validate = function (...args) { if (args[1]?.stripUnknown) world.schema ??= this; return validate.apply(this, args); };
}

// the POST routes of /api/ai, read from the router
function pathsOf(router, prefix) {
    return router.stack.flatMap(l => l.route ? [prefix + l.route.path] : l.handle?.stack ? pathsOf(l.handle, prefix + (/\\\/(er|ss)\\\//.exec(String(l.regexp)) ? '/' + /\\\/(er|ss)\\\//.exec(String(l.regexp))[1] : '')) : []);
}

export async function startErApi() {
    const express = erRequire('express');
    const router = (await import(pathToFileURL(path.join(root, 'src/routes/ai/ai.route.ts')).href)).default;
    const app = express();
    app.use(express.json({ limit: '70mb' }));
    // the token check of ErMcp (ErApi /api/auth/token/check): the token 'expired' is refused, any other is valid. Before the recorder: it is not a call of a tool
    app.post('/api/auth/token/check', (req, res) => { world.tokenChecks = (world.tokenChecks ?? 0) + 1; if (req.headers.authorization === 'Bearer expired') res.status(401).json({ message: 'auth token expired' }); else res.json({ status: 'OK' }); });
    app.use((req, res, next) => { res.on('finish', () => { world.last = { path: req.originalUrl, status: res.statusCode, tier: res.getHeader('x-tier') }; }); next(); });
    app.use('/api/ai', router);
    const http = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    return { url: `http://127.0.0.1:${http.address().port}`, paths: pathsOf(router, '/api/ai'), close: () => new Promise(r => { http.closeAllConnections(); http.close(r); }) };
}
