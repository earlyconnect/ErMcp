// Scenarios for every tool: an MCP client calls the real ErMcp, which calls the real code of ErApi (see erApi.mjs). Run: npm test
// A scenario proves a rule that a tool description states, or that the AI gets the message of ErApi when it breaks the rule.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { resetWorld, startErApi, world } from './erApi.mjs';
import { TOOLS } from '../dist/tools.js';

console.log = () => {}; // ErApi prints each new id

const PORT = 3910;
const erApi = await startErApi();
const erMcp = spawn(process.execPath, [fileURLToPath(new URL('../dist/server.js', import.meta.url))],
    { env: { ...process.env, PORT: String(PORT), ER_API_BASE_URL: erApi.url, MCP_ALLOWED_HOSTS: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((ok, no) => { erMcp.stdout.once('data', ok); erMcp.once('exit', code => no(new Error('ErMcp stopped: ' + code))); });
const client = new Client({ name: 'test', version: '1' });
await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${PORT}/mcp`), { requestInit: { headers: { Authorization: 'Bearer test' } } }));
const { tools } = await client.listTools();
after(async () => { await client.close(); erMcp.kill(); await erApi.close(); });
beforeEach(() => { resetWorld(); });

// ----- helpers -----
async function call(name, args = {}) {
    world.calls.length = 0; world.external.length = 0; world.schema = undefined; world.last = undefined;
    const r = await client.callTool({ name, arguments: args });
    return { isError: !!r.isError, text: r.content[0].text };
}
async function ok(name, args) {
    const r = await call(name, args);
    assert.equal(r.isError, false, `${name} was refused: ${r.text} ${world.errors}`);
    return JSON.parse(r.text).data;
}
// refused by ErApi: the AI gets its message, and nothing is saved
async function refused(name, args, status, message) {
    const r = await call(name, args);
    assert.equal(r.isError, true, `${name} was not refused: ${r.text}`);
    assert.ok(world.last, 'refused by the input schema of the tool, not by ErApi: ' + r.text);
    assert.equal(world.last.status, status, r.text);
    assert.match(r.text, message);
    assert.deepEqual(fns().filter(f => f.startsWith('set')), [], 'it saved something');
    return r;
}
// refused by the input schema of the tool: ErApi is not called
async function invalid(name, args) {
    const r = await call(name, args);
    assert.equal(r.isError, true, `${name} was accepted`);
    assert.equal(world.last, undefined, 'ErApi was called');
}
const fns = () => world.calls.map(c => c.fn);
const query = fn => { const c = world.calls.find(x => x.fn === fn); assert.ok(c, `${fn} was not called: ${fns()}`); return c; };
const sent = to => world.external.filter(e => e.to === to).map(e => e.args);
const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const dateOf = v => v.toISOString().slice(0, 10);

describe('all tools', () => {
    test('there is one tool for each endpoint of /api/ai', () => {
        assert.deepEqual(TOOLS.map(t => t.path).sort(), [...erApi.paths].sort());
        assert.equal(tools.length, TOOLS.length);
    });
    test('the descriptions are short (some clients cut at 2048 characters), and the schemas have no $ref', () => {
        for (const t of tools) {
            assert.ok(t.description.length <= 1200, `${t.name}: ${t.description.length}`);
            assert.ok(!JSON.stringify(t.inputSchema).includes('$ref'), t.name);
        }
    });
    test('a description names only tools that exist', () => {
        const names = new Set(tools.map(t => t.name));
        for (const t of tools) for (const [n] of JSON.stringify(t).matchAll(/\b(get|set|send)_[a-z_]+\b/g)) assert.ok(names.has(n), `${t.name} names ${n}`);
    });
    test('every tool that changes something asks for the approval of the user', () => {
        for (const t of TOOLS) if (t.effect !== 'read' && t.name !== 'get_ss_ticket') assert.match(t.description, /approv/, t.name);
    });

    // the fields of ErApi that a tool does not have, with the reason
    const notExposed = {
        set_repair_log_add: ['RepairLogId', 'HelpByTriageYn'], // must be empty; always N for a new visit
        set_ticket_part_add: ['PartStatus'], // always NP
        set_er_ticket_create: ['CxCellPhone1', 'CxEmail1'] // old names
    };
    const sample = (k, s) => {
        if (s.const !== undefined) return s.const;
        if (s.enum) return s.enum[0];
        if (s.type === 'array') return [sample(k, s.items)];
        if (s.type === 'object') return Object.fromEntries(Object.entries(s.properties).map(([a, b]) => [a, sample(a, b)]));
        if (s.type === 'integer') return 2;
        if (s.format === 'uri') return 'https://teststorage.blob.core.windows.net/earlyrepair7/a.jpg';
        if (k === 'PhoneNo') return '8185550123';
        if (k === 'ScheduleTime') return '0900';
        if (/Time$/.test(k)) return '09:30';
        if (/Date|WTerm/.test(k)) return '2026-12-10';
        if (k === 'CxState') return 'CA';
        return s.maxLength === 1 ? 'O' : '12';
    };
    for (const def of TOOLS) test(`${def.name}: the fields are the fields of ErApi`, async () => {
        const props = tools.find(t => t.name === def.name).inputSchema.properties ?? {};
        const args = Object.fromEntries(Object.entries(props).map(([k, s]) => [k, sample(k, s)]));
        const r = await call(def.name, { ...args, CompanyId: 99, UserId: 99 });
        assert.equal(world.last?.path, def.path, r.text);
        assert.ok(!r.text.startsWith('{"message":"\\"'), 'Joi refused the sample: ' + r.text);
        assert.equal(world.last.tier, def.effect === 'sms' ? 'aiSms' : def.effect === 'read' || def.name === 'get_ss_ticket' ? 'aiRead' : 'aiWrite');
        for (const c of world.calls) if (c.p?.CompanyId !== undefined) assert.equal(c.p.CompanyId, 7, 'the company must come from the token');
        const d = world.schema?.describe(), joi = d ? Object.keys((d.type === 'array' ? d.items[0] : d).keys ?? {}) : [];
        const mine = Object.keys(def.arrayBody ? props[def.arrayBody].items.properties : props);
        assert.deepEqual(mine.filter(k => !joi.includes(k)), [], 'unknown to ErApi');
        assert.deepEqual(joi.filter(k => !mine.includes(k)).sort(), [...(notExposed[def.name] ?? [])].sort(), 'not in the tool');
    });
});

// ----- reads -----
describe('get_ticket', () => {
    test('without TicketNo, Search or a complete date range it is refused', async () => {
        await refused('get_ticket', {}, 400, /a date range is required/);
        await refused('get_ticket', { OverallStatus: 'O', TechUserId: 5 }, 400, /a date range is required/);
        await refused('get_ticket', { ScheduleDateFrom: day(0) }, 400, /a date range is required/);
        await refused('get_ticket', { ScheduleDateFrom: day(0), CreateDateTo: day(0) }, 400, /a date range is required/);
    });
    test('wrong dates are refused, also when they are not used', async () => {
        await refused('get_ticket', { ScheduleDateFrom: '2026-12-10', ScheduleDateTo: '2026-12-01' }, 400, /must not be after/);
        await refused('get_ticket', { TicketNo: 'A1', CreateDateFrom: '2026-02-31' }, 400, /not a valid date/);
        await invalid('get_ticket', { ScheduleDateFrom: 'today', ScheduleDateTo: 'today' });
    });
    test('the open jobs of a technician today', async () => {
        world.db.getTicket_List = () => [{ TicketNo: 'A1', RepairLogId: 55 }];
        const d = await ok('get_ticket', { ScheduleDateFrom: day(0), ScheduleDateTo: day(0), OverallStatus: 'O', TechUserId: 5 });
        assert.equal(d.Ticket[0].RepairLogId, 55);
        const q = query('getTicket_List');
        assert.equal(q.p.TechUserId, 5);
        assert.match(q.sql, /tx\.ScheduleDate >= @ScheduleDateFrom/);
        assert.match(q.sql, /rs\.OverallStatus in \(@Status1, @Status2, @Status3\)/);
    });
    test('with TicketNo or Search the dates, statuses and RedoYn are ignored; RefType and TechUserId are not', async () => {
        for (const key of [{ TicketNo: 'A1' }, { Search: 'Smith' }]) {
            await ok('get_ticket', { ...key, OverallStatus: 'O', RepairStatus: 'X', RedoYn: 'Y', CreateDateFrom: day(-1), CreateDateTo: day(0), RefType: 'SS', TechUserId: 5 });
            const { sql } = query('getTicket_List');
            assert.doesNotMatch(sql, /@Status1|= @RepairStatus|@CreateDateFrom|and tx\.RedoTicketNo is not null/);
            assert.match(sql, /@RefType/);
            assert.match(sql, /@TechUserId/);
        }
    });
    test('more than one ticket number, separated by commas', async () => {
        await ok('get_ticket', { TicketNo: 'A1, B2' });
        const { p } = query('getTicket_List');
        assert.deepEqual([p.TicketNo0, p.TicketNo1], ['A1', 'B2']);
    });
    test('Search: the start of a number, a part of a name, short text exactly', async () => {
        const sql = async Search => { await ok('get_ticket', { Search }); return query('getTicket_List').sql; };
        const contains = /like '%' \+ @Search \+ '%'/;
        for (const s of ['(818) 555-0123', 'SNWV95006557']) {
            const q = await sql(s);
            assert.match(q, /tx\.SerialNo like @Search \+ '%'/);
            assert.doesNotMatch(q, contains);
        }
        assert.match(await sql('Smith'), contains);
        const short = await sql('Lee');
        assert.match(short, /tx\.SerialNo = @Search/);
        assert.doesNotMatch(short, contains);
    });
    test('OverallStatus: C has claimed too, OC has not; AccountId replaces RefType', async () => {
        const status = async OverallStatus => {
            await ok('get_ticket', { OverallStatus, AccountId: 'LG:123', RefType: 'SS', CompleteDateFrom: day(-1), CompleteDateTo: day(0) });
            const { p } = query('getTicket_List');
            return [p.Status1, p.Status2, p.Status3, p.RefType, p.AccountNo];
        };
        assert.deepEqual(await status('C'), ['C', 'F', null, 'LG', '123']);
        assert.deepEqual(await status('OC'), ['O', 'C', null, 'LG', '123']);
        assert.deepEqual(await status('OCF'), ['O', 'C', 'F', 'LG', '123']);
        assert.deepEqual(await status('OP'), ['O', 'P', null, 'LG', '123']);
    });
});

describe('get_ss_ticket', () => {
    test('not found: a sync is requested and the AI is told to try again', async () => {
        const r = await call('get_ss_ticket', { TicketNo: '4100000001' });
        assert.equal(world.last.status, 404);
        assert.match(r.text, /sync with Samsung was requested; try again in a minute/);
        query('setBackgroundJob');
    });
    test('a new ticket (ST010) is acknowledged at Samsung, another one is not: so the tool is not read only', async () => {
        world.db.getSsTicket_Detail = () => [{ TicketNo: '41', Status: 'ST010', ModelCode: 'M' }];
        assert.equal((await ok('get_ss_ticket', { TicketNo: '41' })).Ticket.Status, 'ST015');
        assert.equal(sent('N2.UpdateSO')[0][0].jobInfo.status, 'ST015');
        world.db.getSsTicket_Detail = () => [{ TicketNo: '41', Status: 'ST025' }];
        const d = await ok('get_ss_ticket', { TicketNo: '41' });
        assert.deepEqual(Object.keys(d), ['Ticket', 'UsedPart', 'Message', 'RepairHist', 'Saw', 'Alert']);
        assert.equal(world.external.length, 0);
        assert.equal(tools.find(t => t.name === 'get_ss_ticket').annotations.readOnlyHint, false);
    });
});

describe('the other reads', () => {
    test('get_repair_log: oldest first, with the fields of the description; an unknown ticket is an empty list', async () => {
        assert.deepEqual(await ok('get_repair_log', { RefType: 'ER', TicketNo: 'NO' }), []);
        const { sql } = query('getRepairLog');
        assert.match(sql, /order by rl\.RepairLogId$/);
        assert.match(sql, /as FinalRecordYn/);
        assert.match(sql, /rl\.ScheduleDate is null or rl\.ScheduleDate > .* as FutureScheduleYn/);
        await invalid('get_repair_log', { TicketNo: 'A1' });
    });
    test('get_ticket_part: finds the RefType; unknown number 404; a wrong RefType is an empty list', async () => {
        await refused('get_ticket_part', { TicketNo: 'NO' }, 404, /No Ticket Found/);
        world.db.getTicketNo_RefType = () => [{ RefType: 'LG' }, { RefType: 'ER' }];
        await ok('get_ticket_part', { TicketNo: 'A1' });
        assert.equal(query('getTicketPart').p.RefType, 'LG');
        assert.match(query('getTicketNo_RefType').sql, /when 'O' then 1 when 'P' then 1 else 2 end, tno\.TicketImportTime desc/);
        assert.deepEqual(await ok('get_ticket_part', { TicketNo: 'A1', RefType: 'SS' }), []);
    });
    test('get_technician_list: in the area of the ticket; Y for everyone without an area; no private data', async () => {
        world.db.getUser_Full = () => [
            { UserId: 5, UserName: 'Ann', LocationIds: '1,2', EngineerCodes: 'E5', EmpSsn: 'x', LoginName: 'x' },
            { UserId: 6, UserName: 'Bob', LocationIds: '12', EngineerCodes: null }];
        world.db.getTicket_LocationId = () => [{ LocationId: 2 }];
        assert.deepEqual(await ok('get_technician_list', { RefType: 'ER', TicketNo: 'A1' }), [
            { UserId: 5, UserName: 'Ann', LocationIds: '1,2', EngineerCodes: 'E5', TechnicianInArea: 'Y' },
            { UserId: 6, UserName: 'Bob', LocationIds: '12', EngineerCodes: null, TechnicianInArea: 'N' }]);
        world.db.getTicket_LocationId = () => [];
        assert.ok((await ok('get_technician_list', { RefType: 'ER', TicketNo: 'NO' })).every(t => t.TechnicianInArea === 'Y'));
    });
    test('get_avail_schedule_by_tech: the scheduled jobs are counted on all the days', async () => {
        const a = { TechUserId: 5, RefType: 'ER', TicketNo: 'A1', StartDate: day(1) };
        assert.deepEqual(await ok('get_avail_schedule_by_tech', a), { AvailDate: [] });
        const q = query('getAvailSchedule_Date');
        assert.equal(q.p.Days, 14);
        assert.match(q.sql, /cp\.num <= @Days/);
        assert.match(q.sql, /tx\.ScheduleDate between @StartDate and dateadd\(dd, @Days - 1, @StartDate\)/);
        await ok('get_avail_schedule_by_tech', { ...a, Days: 60 });
        assert.equal(query('getAvailSchedule_Date').p.Days, 60);
        await refused('get_avail_schedule_by_tech', { ...a, StartDate: '2026-02-31' }, 400, /StartDate is not a valid date/);
        await invalid('get_avail_schedule_by_tech', { ...a, Days: 367 });
    });
    test('get_part_dist: all vendors, or the vendors of a ticket; unknown ticket 404', async () => {
        await ok('get_part_dist');
        assert.equal(query('getPartDist').p.TicketNo, null);
        await refused('get_part_dist', { TicketNo: 'NO' }, 404, /No Ticket Found/);
        world.db.getTicketNo_RefType = () => [{ RefType: 'ER' }, { RefType: 'SS' }];
        await ok('get_part_dist', { TicketNo: 'A1', RefType: 'SS' });
        assert.equal(query('getPartDist').p.RefType, 'SS');
    });
    test('the lists of the company have the fields that the descriptions name', async () => {
        const has = async (tool, fn, args, ...names) => {
            await ok(tool, args);
            for (const n of names) assert.match(query(fn).sql, new RegExp('\\b' + n + '\\b'), tool + ' ' + n);
        };
        await has('get_repair_status', 'getRepairStatus', { OverallStatus: 'O' }, 'RepairStatus', 'OverallStatus');
        assert.equal(query('getRepairStatus').p.OverallStatus, 'O');
        await has('get_part_status', 'getPartStatus', { PartStatus: 'NP' }, 'PartStatus', 'OverallStatus');
        await has('get_ticket_action', 'getTicketAction', {}, 'ActionId', 'ActionName');
        await has('get_time_slot', 'getTimeSlot', {}, 'TimeSlotId', 'SlotDesc', 'StartTime6', 'EndTime6');
        await has('get_product_category', 'getProductCategoryEr', {}, 'ProductCategoryEr', 'ProductGroup');
    });
});

// ----- SMS -----
describe('get_chat and send_chat', () => {
    const PhoneNo = '8185550123';
    beforeEach(() => {
        world.db.getCompany = () => [{ SmsServiceType: 'TW', SmsPhoneNo: '1' }];
        world.db.getCompanyFullName = () => [{ CompanyFullName: 'Fix Co' }];
    });
    test('get_chat needs a phone number or an e-mail, and compares only the digits', async () => {
        await refused('get_chat', {}, 400, /PhoneNo or CxEmail is required/);
        await ok('get_chat', { PhoneNo: '(818) 555-0123' });
        const q = query('getChat');
        assert.equal(q.p.CellPhoneNo, PhoneNo);
        assert.match(q.sql, /c\.CellPhoneNo = @CellPhoneNo and c\.Msg <> ''/);
        assert.match(q.sql, /order by EventTime$/);
        await ok('get_chat', { PhoneNo: '+1 818 555 0123' });
        assert.equal(query('getChat').p.CellPhoneNo, '18185550123');
        await invalid('get_chat', { PhoneNo, Range: 'year' });
    });
    test('send_chat: the company name is added to the first text in 30 days only; a leading [...] is removed', async () => {
        assert.deepEqual(await ok('send_chat', { PhoneNo: '(818) 555-0123', Message: 'Hello' }), { Sent: true });
        assert.equal(sent('SMS')[0][4], PhoneNo);
        assert.match(sent('SMS')[0][5], /^Hello - Fix Co/);
        world.db.getSentChat30Days = () => [{}];
        await ok('send_chat', { PhoneNo, Message: 'Hello again' });
        assert.equal(sent('SMS')[0][5], 'Hello again');
        await ok('send_chat', { PhoneNo, Message: '[Ann] Hi' });
        assert.equal(sent('SMS')[0][5].trim(), 'Hi');
    });
    test('send_chat: 400 = not sent (number, blocked text, provider, no SMS service)', async () => {
        for (const bad of ['5550123', '0818555012', '1234567890123456']) {
            await refused('send_chat', { PhoneNo: bad, Message: 'x' }, 400, /invalid PhoneNo/);
            assert.equal(sent('SMS').length, 0);
        }
        world.db.getBlockedText = () => [{ BlockedText: 'loan' }];
        await refused('send_chat', { PhoneNo, Message: 'a loan' }, 400, /blocked text \[loan\]/);
        assert.equal(sent('SMS').length, 0);
        world.db.getBlockedText = () => [];
        world.answer.SMS = 'Attempt to send to unsubscribed recipient';
        await refused('send_chat', { PhoneNo, Message: 'x' }, 400, /Error from Twilio/);
        for (const company of [[], [{ SmsServiceType: '' }]]) {
            world.db.getCompany = () => company;
            await refused('send_chat', { PhoneNo, Message: 'x' }, 400, /sms configuration not set/);
            assert.equal(sent('SMS').length, 0);
        }
        await invalid('send_chat', { PhoneNo, Message: '  ' });
    });
    test('send_chat: sent but not logged is a Warning, not an error', async () => {
        world.db.setScChat = () => { throw new Error('db'); };
        const d = await ok('send_chat', { PhoneNo, Message: 'x' });
        assert.equal(d.Sent, true);
        assert.match(d.Warning, /was sent, but/);
        assert.equal(sent('SMS').length, 1);
    });
    test('send_chat: after a server error the AI is told not to send again', async () => {
        world.db.getBlockedText = () => { throw new Error('db'); };
        assert.match((await call('send_chat', { PhoneNo, Message: 'x' })).text, /do not send it again without asking the user/);
    });
});

// ----- visits -----
const statuses = { getRepairLog_OverallStatus: p => [{ OverallStatus: { READY: 'O', WAIT: 'P', DONE: 'C', PAID: 'F', CANCEL: 'N' }[p.RepairStatus] }] };
const openTicket = { RefType: 'ER', TicketNo: 'A1', OverallStatus: 'P', Today: day(0), ModelCode: 'M1', SerialNo: 'S123' };
const schedule = { TechUserId: 5, ScheduleDate: day(2), TimeSlotId: 3 };
const users = { getUser_Exists: p => [5, 6].includes(p.UserId) ? [{ Found: 1 }] : [] };
// a technician of another company and a date that does not exist are refused
const wrongVisits = [[{ TechUserId: 999 }, /TechUserId 999 is not a user of the company/], [{ TechUserId2nd: 999 }, /TechUserId2nd 999 is not a user of the company/],
    [{ ScheduleDate: '2026-02-31' }, /ScheduleDate is not a valid date/]];

describe('set_repair_log_add', () => {
    const a = { RefType: 'ER', TicketNo: 'A1', RepairStatus: 'READY' };
    beforeEach(() => { Object.assign(world.db, statuses, users, { getTicketInfo4RepairLog: () => [openTicket] }); });
    test('a scheduled visit is added; it is not sent to the manufacturer', async () => {
        for (const RefType of ['ER', 'SS', 'SP', 'NSA', 'SB']) {
            const d = await ok('set_repair_log_add', { ...a, ...schedule, RefType });
            assert.equal(d.Saved, true);
            const { p, sql } = query('setRepairLog_Create');
            assert.equal(d.RepairLogId, p.RepairLogId);
            assert.deepEqual([p.TechUserId, dateOf(p.ScheduleDate), p.TimeSlotId, p.HelpByTriageYn], [5, day(2), 3, 'N']);
            assert.match(sql, /isnull\(@EstRepairMin, 60\)/);
            assert.match(sql, /CsrRescheduleRepairStatus/);
            assert.equal(query('getRepairLog_Changed').p.RepairLogId, null, 'ErApi changed: a new visit may be sent now'); // no id = no row = no sync
            assert.deepEqual(world.external, []);
        }
    });
    test('refused: there is already a future or unscheduled visit, and the message has its id', async () => {
        world.db.getRepairLog_NewVisitAllowed = () => [{ AllowMutiFutureVisitYn: 'N', FutureScheduleYn: 'Y', LastRepairLogId: 77 }];
        await refused('set_repair_log_add', { ...a, ...schedule }, 400, /RepairLogId 77/);
        world.db.getRepairLog_NewVisitAllowed = () => [{ AllowMutiFutureVisitYn: 'Y', FutureScheduleYn: 'Y', LastRepairLogId: 77 }]; // a setting of the company
        await ok('set_repair_log_add', { ...a, ...schedule });
    });
    test('refused: technician, date or time slot is missing', async () => {
        await refused('set_repair_log_add', { ...a, ScheduleDate: day(2), TechUserId: 5 }, 400, /Input Time Slot/);
        await refused('set_repair_log_add', { ...a, RepairStatus: 'WAIT', ScheduleDate: day(2) }, 400, /Input Time Slot/);
        await refused('set_repair_log_add', { ...a, ScheduleDate: day(2), TimeSlotId: 3 }, 400, /assign technician/);
        await refused('set_repair_log_add', { ...a, TechUserId: 5 }, 400, /assign schedule date/);
        await ok('set_repair_log_add', { ...a, RepairStatus: 'WAIT' }); // a pending visit needs nothing
    });
    test('refused: unknown ticket, closed ticket, unknown action', async () => {
        await refused('set_repair_log_add', { ...a, ...schedule, ActionId: 9 }, 400, /ActionId 9 is not a ticket action/);
        for (const OverallStatus of ['C', 'F']) {
            world.db.getTicketInfo4RepairLog = () => [{ ...openTicket, OverallStatus }];
            await refused('set_repair_log_add', { ...a, ...schedule }, 400, /cannot edit completed\/claimed/);
        }
        world.db.getTicketInfo4RepairLog = () => [];
        await refused('set_repair_log_add', { ...a, ...schedule }, 404, /No Ticket Found/);
    });
    test('refused: unknown technician, a date that does not exist', async () => {
        for (const [args, message] of wrongVisits) await refused('set_repair_log_add', { ...a, ...schedule, ...args }, 400, message);
    });
    test('a date in the past is not refused', async () => { await ok('set_repair_log_add', { ...a, ...schedule, ScheduleDate: day(-3) }); });
    test('refused by the tool: no RepairStatus, a date in another format, a long note', async () => {
        await invalid('set_repair_log_add', { RefType: 'ER', TicketNo: 'A1' });
        await invalid('set_repair_log_add', { ...a, ...schedule, ScheduleDate: '12/10/2026' });
        await invalid('set_repair_log_add', { ...a, ...schedule, NoteInternal: 'x'.repeat(1025) });
    });
});

describe('set_repair_log_update', () => {
    const saved = {
        RefType: 'ER', TicketNo: 'A1', TechUserId: '5', TechUserId2nd: '', ScheduleDate: day(1), TimeSlotId: '3', EstRepairMin: '90',
        SymptomByCx: 'no ice', RepairStatus: 'READY', NoteInternal: 'old note', TriageNote: 'old triage'
    };
    const id = { RepairLogId: 55 };
    // what the SQL says about the change (it compares the new values with the saved visit)
    const changed = (RefType, row) => {
        world.db.getRepairLog_Saved = () => [{ ...saved, RefType }];
        world.db.getRepairLog_Changed = () => [{ FinalVisitYn: 'Y', ...row }];
    };
    const newDate = { ScheduleDateChangedYn: 'Y', NewScheduleDateTime: new Date(day(4) + 'T09:00:00Z'), SpUpdatableYn: 'Y' };
    beforeEach(() => { Object.assign(world.db, statuses, users, { getTicketInfo4RepairLog: () => [openTicket], getRepairLog_Saved: () => [saved] }); });
    test('reschedule: the fields that are not sent keep their value, the status too', async () => {
        await ok('set_repair_log_update', { ...id, ScheduleDate: day(4), TimeSlotId: 2 });
        const { p } = query('setRepairLog_Update');
        assert.deepEqual([p.TechUserId, dateOf(p.ScheduleDate), p.TimeSlotId, p.EstRepairMin, p.SymptomByCx, p.RepairStatus, p.NoteInternal, p.TriageNote],
            [5, day(4), 2, 90, 'no ice', 'READY', 'old note', 'old triage']);
    });
    test('an empty text clears a field', async () => {
        await ok('set_repair_log_update', { ...id, NoteInternal: '', RepairStatus: 'WAIT', ScheduleDate: '', TimeSlotId: '', TechUserId: '' });
        const { p } = query('setRepairLog_Update');
        assert.deepEqual([p.NoteInternal, p.ScheduleDate, p.TimeSlotId, p.TechUserId], [null, null, null, null]);
    });
    test('refused: nothing to change, unknown visit, a visit of another ticket', async () => {
        await refused('set_repair_log_update', { ...id, RefType: 'ER', TicketNo: 'A1' }, 400, /nothing to change/);
        await refused('set_repair_log_update', { ...id, TicketNo: 'B2', NoteInternal: 'x' }, 400, /is a visit of ticket A1/);
        world.db.getRepairLog_Saved = () => [];
        await refused('set_repair_log_update', { ...id, NoteInternal: 'x' }, 400, /not a visit of the company/);
    });
    test('refused: unknown technician, a date that does not exist', async () => {
        for (const [args, message] of wrongVisits) await refused('set_repair_log_update', { ...id, ...args }, 400, message);
    });
    test('refused: technician, date or time slot cleared while the visit is ready', async () => {
        await refused('set_repair_log_update', { ...id, TimeSlotId: '' }, 400, /Input Time Slot/);
        await refused('set_repair_log_update', { ...id, TechUserId: '' }, 400, /assign technician/);
        await refused('set_repair_log_update', { ...id, ScheduleDate: '' }, 400, /assign schedule date/);
    });
    test('complete a visit: not with a future date, not without a model code and a real serial number', async () => {
        for (const RepairStatus of ['DONE', 'PAID']) {
            await refused('set_repair_log_update', { ...id, RepairStatus }, 400, /future date/);
            for (const t of [{ ModelCode: '' }, { SerialNo: null }, { SerialNo: 'at home' }, { SerialNo: 'CONFIRM' }]) {
                world.db.getTicketInfo4RepairLog = () => [{ ...openTicket, ...t }];
                await refused('set_repair_log_update', { ...id, RepairStatus, ScheduleDate: day(0) }, 400, /Model Code and Serial #/);
            }
            world.db.getTicketInfo4RepairLog = () => [openTicket];
            await ok('set_repair_log_update', { ...id, RepairStatus, ScheduleDate: day(0) });
        }
        world.db.getTicketInfo4RepairLog = () => [{ ...openTicket, OverallStatus: 'C' }];
        await refused('set_repair_log_update', { ...id, NoteInternal: 'x' }, 400, /cannot edit completed\/claimed/);
    });
    test('a change of the current visit is sent to the manufacturer, not for ER and LG', async () => {
        world.db.getTicketInfo4RepairLog = () => [{ ...openTicket, Status: 'ST025' }];
        for (const [RefType, to] of [['SS', 'N2.UpdateSO'], ['SP', 'SP.SetRepairLogSchedule'], ['NSA', 'NSA.SetTicketSchedule'], ['SB', 'SB.SetTicketSchedule'], ['ER', null], ['LG', null]]) {
            changed(RefType, newDate);
            await ok('set_repair_log_update', { ...id, ScheduleDate: day(4) });
            assert.deepEqual(world.external.map(e => e.to), to ? [to] : [], RefType);
        }
        changed('SS', { ...newDate, FinalVisitYn: 'N' }); // an old visit
        await ok('set_repair_log_update', { ...id, ScheduleDate: day(4) });
        assert.deepEqual(world.external, []);
    });
    test('refused by the manufacturer system: 400, and the visit is not saved', async () => {
        changed('NSA', newDate);
        world.answer['NSA.SetTicketSchedule'] = 'date not allowed';
        await refused('set_repair_log_update', { ...id, ScheduleDate: day(4) }, 400, /sync to NSA \(NSA\) failed, so the changes were not saved: date not allowed/);
        changed('LG', { RepairStatusChangedYn: 'Y', IsOldRepairStatusInitialYn: 'Y', NewOverallStatus: 'O' });
        const d = await ok('set_repair_log_update', { ...id, RepairStatus: 'READY' });
        assert.deepEqual(Object.keys(d).sort(), ['RefType', 'RepairLogId', 'Saved', 'TicketNo']); // no SyncErrMsg or Warning any more
    });
    test('ActionId: a work record with the note of this call', async () => {
        world.db.getTicketAction_Exists = () => [{ ActionId: 4 }];
        await ok('set_repair_log_update', { ...id, ActionId: 4, NoteInternal: 'called' });
        assert.equal(query('setRepairLog_Work').p.NoteInternal, 'called');
        await ok('set_repair_log_update', { ...id, ActionId: 4 });
        assert.equal(query('setRepairLog_Work').p.NoteInternal, null);
    });
    test('the second technician, the triage help and an unknown time slot', async () => {
        await ok('set_repair_log_update', { ...id, TechUserId2nd: 6, HelpByTriageYn: 'Y' });
        const { sql } = query('setRepairLog_Update');
        assert.match(sql, /TechUserId2nd = case when rt\.Need2ndTechYn = 'Y'/);
        assert.match(sql, /HelpByTriageTime = isnull\(rl\.HelpByTriageTime/);
        assert.match(sql, /left outer join RP_TimeSlot ts .* ts\.TimeSlotId = @TimeSlotId/);
        await invalid('set_repair_log_update', { ...id, HelpByTriageYn: 'N' });
    });
    test('after a server error the AI is told to read before it tries again', async () => {
        world.db.setRepairLog_Update = () => { throw new Error('db'); };
        const r = await call('set_repair_log_update', { ...id, NoteInternal: 'x' });
        assert.equal(world.last.status, 500);
        assert.match(r.text, /Read the current data before you try again/);
    });
});

// ----- comments, notes, parts, attachments -----
// every ticket exists, except NO
const ticketsFrom = fn => { world.db[fn] = p => p.TicketNo === 'NO' ? [] : [{ RefType: p.RefType, TicketNo: p.TicketNo, OverallStatus: 'O', Status: 'ST025' }]; };

describe('set_ticket_comment', () => {
    beforeEach(() => ticketsFrom('getTicketExtra'));
    const row = { RefType: 'SP', TicketNo: 'A1', Comment: 'customer called' };
    test('a comment is saved and not sent to ServicePower', async () => {
        assert.deepEqual(await ok('set_ticket_comment', { TicketComment: [{ ...row, TechAlertYn: 'Y' }] }), [{ RefType: 'SP', TicketNo: 'A1', Saved: true }]);
        const { p, sql } = query('setTicketComment_Comment');
        assert.deepEqual([p.Comment, p.TechAlertYn, p.OfficeAlertYn], ['customer called', 'Y', 'N']);
        assert.match(sql, /'N' as SpCommentYn/);
        assert.deepEqual(world.external, []);
        assert.ok(!fns().includes('setTicketComment_Work'));
    });
    test('ActionType is the name of an action', async () => {
        await ok('set_ticket_comment', { TicketComment: [{ ...row, ActionType: 'Call customer' }] });
        const { p, sql } = query('setTicketComment_Work');
        assert.equal(p.ActionName, 'Call customer');
        assert.match(sql, /ta\.ActionName = @ActionName/);
    });
    test('one unknown ticket: nothing is saved', async () => {
        await refused('set_ticket_comment', { TicketComment: [row, { ...row, TicketNo: 'NO' }] }, 404, /No Ticket Found: NO/);
    });
    test('1 to 50 comments, not empty', async () => {
        for (const TicketComment of [[], Array(51).fill(row), [{ ...row, Comment: ' ' }]]) await invalid('set_ticket_comment', { TicketComment });
        await ok('set_ticket_comment', { TicketComment: Array(50).fill(row) });
    });
});

describe('set_ticket_extra_triage_note', () => {
    beforeEach(() => ticketsFrom('getTicketExtra'));
    const TicketExtra = [{ RefType: 'ER', TicketNo: 'A1' }, { RefType: 'SS', TicketNo: 'B2' }];
    test('the same note on each ticket, an empty note clears it', async () => {
        await ok('set_ticket_extra_triage_note', { TriageNote: 'check fan', TicketExtra });
        assert.deepEqual(world.calls.filter(c => c.fn === 'setTicketExtra_TriageNote').map(c => [c.p.TicketNo, c.p.TriageNote]), [['A1', 'check fan'], ['B2', 'check fan']]);
        assert.doesNotMatch(query('setTicketExtra_TriageNote').sql, /RP_RepairLog/);
        await ok('set_ticket_extra_triage_note', { TriageNote: '', TicketExtra });
        assert.equal(query('setTicketExtra_TriageNote').p.TriageNote, null);
    });
    test('one unknown ticket: nothing is saved; up to 100 tickets and 1024 characters', async () => {
        await refused('set_ticket_extra_triage_note', { TriageNote: 'x', TicketExtra: [...TicketExtra, { RefType: 'ER', TicketNo: 'NO' }] }, 404, /No Ticket Found/);
        await ok('set_ticket_extra_triage_note', { TriageNote: 'x'.repeat(1024), TicketExtra: Array(100).fill(TicketExtra[0]) });
        await invalid('set_ticket_extra_triage_note', { TriageNote: 'x'.repeat(1025), TicketExtra });
        await invalid('set_ticket_extra_triage_note', { TriageNote: 'x', TicketExtra: Array(101).fill(TicketExtra[0]) });
        await invalid('set_ticket_extra_triage_note', { TicketExtra });
    });
});

describe('set_ticket_part_add', () => {
    beforeEach(() => ticketsFrom('getTicketInfo4PartAdd'));
    const part = { RefType: 'ER', TicketNo: 'A1', PartNo: 'da97-123' };
    test('a part is added as NP for the next visit, quantity 1; the same part is added again', async () => {
        for (let i = 0; i < 2; i++) {
            assert.equal((await ok('set_ticket_part_add', { TicketPart: [part] })).TicketPart.length, 1);
            const { p, sql } = query('setTicketPartAdd');
            assert.deepEqual([p.PartNo, p.Qty, p.RepairLogId, p.PdId], ['DA97-123', 1, null, null]);
            assert.match(sql, /'NP' as PartStatus/);
        }
        assert.deepEqual(world.external, []);
    });
    test('refused: two tickets, a visit of another ticket, a vendor that is not in get_part_dist', async () => {
        world.db.getRepairLog_IdsOfTicket = () => [{ RepairLogId: 55 }];
        world.db.getPartDist = () => [{ PdId: 3, PdRefType: 'SS' }];
        await refused('set_ticket_part_add', { TicketPart: [part, { ...part, TicketNo: 'B2' }] }, 400, /same ticket/);
        await refused('set_ticket_part_add', { TicketPart: [{ ...part, RepairLogId: 56 }] }, 400, /56 is not a visit of ticket A1/);
        await refused('set_ticket_part_add', { TicketPart: [{ ...part, PdId: 4 }] }, 400, /PdId 4 is not a part vendor/);
        await refused('set_ticket_part_add', { TicketPart: [{ ...part, TicketNo: 'NO' }] }, 404, /No Ticket Found/);
        await ok('set_ticket_part_add', { TicketPart: [{ ...part, RepairLogId: 55, PdId: 3 }] });
    });
    test('Samsung: sent first; when it refuses, 400 and nothing is saved', async () => {
        const ss = { TicketPart: [{ ...part, RefType: 'SS' }] };
        const d = await ok('set_ticket_part_add', ss);
        assert.deepEqual(Object.keys(d).sort(), ['RefType', 'TicketNo', 'TicketPart']); // no SyncErrMsg any more
        assert.equal(sent('N2.UpdateSO')[0][0].partList[0].partNo, 'DA97-123');
        assert.ok(fns().indexOf('setBackgroundJob') > fns().lastIndexOf('setTicketPartAdd'), 'the sync job is asked for after the parts are saved');
        world.answer['N2.UpdateSO'] = { code: '9', message: 'invalid part' };
        await refused('set_ticket_part_add', ss, 400, /sync to Samsung \(SS\) failed, so the changes were not saved: invalid part/);
    });
    test('the limits of the fields', async () => {
        for (const bad of [{ PartNo: 'x'.repeat(41) }, { PartDesc: 'x'.repeat(81) }, { Qty: 0 }, { Note: 'x'.repeat(513) }, { MfgCode: 'x'.repeat(11) }, { PdId: 'abc' }])
            await invalid('set_ticket_part_add', { TicketPart: [{ ...part, ...bad }] });
        await invalid('set_ticket_part_add', { TicketPart: [] });
        await invalid('set_ticket_part_add', { TicketPart: Array(51).fill(part) });
    });
});

describe('set_ticket_part_delete', () => {
    const row = (TicketPartId, RefType = 'ER') => ({ RefType, TicketNo: 'A1', TicketPartId });
    beforeEach(() => {
        ticketsFrom('getTicketInfo4PartDelete');
        world.db.getTicketPart4Delete = () => [
            { TicketPartId: 1, PartStatus: 'NP', SeqNo: 10, PartNo: 'P1' }, { TicketPartId: 2, PartStatus: 'NP', SeqNo: null, PartNo: 'P2' }, // 2 is not at Samsung
            { TicketPartId: 3, PartStatus: 'PO' }, { TicketPartId: 4, PartStatus: 'NP', DeleteTime: new Date() }, { TicketPartId: 5, PartStatus: 'NP', NsaPartId: 8 }];
    });
    test('not ordered parts are deleted', async () => {
        const d = await ok('set_ticket_part_delete', { TicketPart: [row(1), row(2)] });
        assert.deepEqual(d.TicketPart, [{ TicketPartId: 1, Deleted: true }, { TicketPartId: 2, Deleted: true }]);
        assert.deepEqual(world.external, []);
    });
    test('refused, and nothing is deleted when one part is wrong', async () => {
        const no = (TicketPart, status, m) => refused('set_ticket_part_delete', { TicketPart }, status, m);
        await no([row(1), row(3)], 400, /only a part that is not ordered \(NP\)/);
        await no([row(1), row(9)], 400, /9 is not a part of ticket A1/);
        await no([row(4)], 400, /already deleted/);
        await no([row(5, 'NSA')], 400, /is at NSA/);
        await no([row(1), row(1)], 400, /sent twice/);
        await no([row(1), { ...row(2), TicketNo: 'B2' }], 400, /same ticket/);
        await no([{ ...row(1), TicketNo: 'NO' }], 404, /No Ticket Found/);
        world.db.getTicketInfo4PartDelete = () => [{ OverallStatus: 'C' }];
        await no([row(1)], 400, /completed\/claimed/);
    });
    test('Samsung first: a refusal is a 400 and nothing is deleted here', async () => {
        world.answer['N2.DeleteSOPart'] = { code: '9', message: 'in use' };
        await refused('set_ticket_part_delete', { TicketPart: [row(1, 'SS'), row(2, 'SS')] }, 400, /sync to Samsung \(SS\) failed, so the changes were not saved: in use/);
    });
    test('Samsung deletes the first part and refuses the second: only the first is deleted here, 400', async () => {
        world.db.getTicketPart4Delete = () => [{ TicketPartId: 1, PartStatus: 'NP', SeqNo: 10, PartNo: 'P1' }, { TicketPartId: 6, PartStatus: 'NP', SeqNo: 11, PartNo: 'P6' },
            { TicketPartId: 2, PartStatus: 'NP', SeqNo: null, PartNo: 'P2' }];
        let n = 0;
        Object.defineProperty(world.answer, 'N2.DeleteSOPart', { enumerable: true, get: () => (++n === 1 ? { code: '0' } : { code: '9', message: 'in use' }) });
        const r = await call('set_ticket_part_delete', { TicketPart: [row(1, 'SS'), row(6, 'SS'), row(2, 'SS')] });
        assert.equal(world.last.status, 400);
        assert.match(r.text, /Only TicketPartId 1 \(already deleted at Samsung\) were deleted here/);
        assert.deepEqual(world.calls.filter(c => c.fn === 'setTicketPartDelete').map(c => String(c.p.TicketPartId)), ['1']);
        assert.ok(fns().includes('commit'));
    });
    test('Samsung accepts: every part is deleted, no SyncErrMsg', async () => {
        const d = await ok('set_ticket_part_delete', { TicketPart: [row(1, 'SS'), row(2, 'SS')] });
        assert.deepEqual(d, { RefType: 'SS', TicketNo: 'A1', TicketPart: [{ TicketPartId: 1, Deleted: true }, { TicketPartId: 2, Deleted: true }] });
    });
});

describe('set_attachment_add', () => {
    beforeEach(() => {
        ticketsFrom('getTicketExtra');
        world.db.getAttachmentType = p => ['O', 'C', 'R', 'M', 'W'].includes(p.AttachmentType) ? [{}] : [];
    });
    const t = { RefType: 'ER', TicketNo: 'A1' };
    const png = Buffer.from('89504e470d0a1a0a00', 'hex');
    const File = png.toString('base64');
    const own = 'https://teststorage.blob.core.windows.net/earlyrepair7/attachment/a.jpg';
    test('a new file, type O by default; W becomes the waiver agreement', async () => {
        const d = await ok('set_attachment_add', { ...t, File, FileName: 'photo.png' });
        assert.equal(d.Attachments[0].Added, true);
        assert.equal(sent('storage').length, 1);
        assert.equal(query('setAttachment_Insert').p.AttachmentType, 'O');
        await ok('set_attachment_add', { ...t, File, FileName: 'photo.png', AttachmentType: 'W' });
        const { p, sql } = query('setAttachment_Ticket');
        assert.equal(p.WaiverAgreementId, query('setAttachment_Insert').p.AttachmentId);
        assert.match(sql, /@AttachmentType = 'W'/);
    });
    test('refused: no file, no name, wrong type or content, unknown attachment type or ticket', async () => {
        const no = async (args, status, m) => { await refused('set_attachment_add', { ...t, ...args }, status, m); assert.equal(sent('storage').length, 0); };
        await no({}, 400, /File or FileUrls is required/);
        await no({ File }, 400, /FileName is required/);
        await no({ File, FileName: 'a.heic' }, 400, /don't accept the image type/);
        await no({ File, FileName: 'a.exe' }, 400, /not allowed/);
        await no({ File, FileName: 'a.pdf' }, 400, /does not match its extension/);
        await no({ File: '***', FileName: 'a.png' }, 400, /not a valid base64/);
        await no({ File, FileName: 'a.png', AttachmentType: 'ZZ' }, 400, /Unknown AttachmentType/);
        await no({ File, FileName: 'a.png', TicketNo: 'NO' }, 404, /No Ticket Found/);
    });
    test('FileUrls: only the storage of the company; a url that is there is not added again', async () => {
        for (const url of ['https://example.com/a.jpg', 'javascript:alert(1)', own.replace('earlyrepair7', 'earlyrepair8')])
            await refused('set_attachment_add', { ...t, FileUrls: [own, url] }, 400, /storage of your company/);
        assert.equal((await ok('set_attachment_add', { ...t, FileUrls: [own] })).Attachments[0].Added, true);
        world.db.getAttachmentByUrl = () => [{ AttachmentId: 5, DeleteTime: null }];
        assert.equal((await ok('set_attachment_add', { ...t, FileUrls: [own] })).Attachments[0].Added, false);
    });
    test('a file of 700 KB passes ErMcp', async () => {
        await ok('set_attachment_add', { ...t, File: Buffer.concat([png, Buffer.alloc(700 * 1024)]).toString('base64'), FileName: 'big.png' });
    });
});

// ----- tickets -----
describe('set_er_ticket_create', () => {
    const cx = { CxFirstName: 'Jane', CxLastName: 'Doe', CxAddress1: '1 Main St', CxCity: 'Burbank', CxState: 'CA', CxZipCode: '91506-2950' };
    test('a new number and a first visit without a date; phone, e-mail and zip code are cleaned', async () => {
        const d = await ok('set_er_ticket_create', { ...cx, CxCellPhone: '(818) 555-0123', CxEmail: 'a @b.com', ProblemDesc: 'no ice', LaborWTerm: '2027-01-10' });
        assert.match(d.TicketNo, /^ER\d+$/);
        const { p, sql } = query('setErTicketCreate');
        assert.equal(d.RepairLogId, p.RepairLogId);
        assert.deepEqual([p.CxCellPhone, p.CxEmail, p.CxZipCode, p.RepairStatus, p.PostingDate, p.IncludeStatYn, dateOf(p.LaborWTerm)],
            ['8185550123', 'a@b.com', '91506', null, null, 'Y', '2027-01-10']);
        assert.doesNotMatch(/insert into RP_RepairLog\s*\(([^)]*)\)/.exec(sql)[1], /ScheduleDate/);
        assert.match(sql, /isnull\(@RepairStatus, rs\.RepairStatus\)/);
    });
    test('then the visit is scheduled with the RepairLogId of the result, not with a second visit', async () => {
        const { TicketNo, RepairLogId } = await ok('set_er_ticket_create', cx);
        const visit = { RefType: 'ER', TicketNo, TechUserId: '', TechUserId2nd: '', ScheduleDate: '', TimeSlotId: '', EstRepairMin: '', SymptomByCx: '', RepairStatus: 'WAIT', NoteInternal: '', TriageNote: '' };
        Object.assign(world.db, statuses, users, {
            getTicketInfo4RepairLog: () => [openTicket], getRepairLog_Saved: () => [visit],
            getRepairLog_NewVisitAllowed: () => [{ FutureScheduleYn: 'Y', LastRepairLogId: RepairLogId }]
        });
        await ok('set_repair_log_update', { RepairLogId, ...schedule, RepairStatus: 'READY' });
        assert.equal(query('setRepairLog_Update').p.RepairLogId, RepairLogId);
        await refused('set_repair_log_add', { RefType: 'ER', TicketNo, ...schedule, RepairStatus: 'READY' }, 400, /update it with SetRepairLogUpdate/);
    });
    test('a duplicate customer is not refused, a used ticket number is', async () => {
        await ok('set_er_ticket_create', cx);
        await ok('set_er_ticket_create', cx);
        world.db.setErTicketCreate = () => { throw new Error("Violation of PRIMARY KEY constraint 'PK_RP_TicketExtra'"); };
        const r = await call('set_er_ticket_create', { ...cx, TicketNo: 'A1' });
        assert.equal(world.last.status, 409);
        assert.match(r.text, /already used/);
    });
    test('TicketSource: code or description, an unknown one is refused', async () => {
        await refused('set_er_ticket_create', { ...cx, TicketSource: 'WEB' }, 400, /Unknown TicketSource/);
        world.db.getErTicketSource = () => [{ TicketSource: 'WALK' }];
        await ok('set_er_ticket_create', { ...cx, TicketSource: 'Walk in' });
        assert.equal(query('setErTicketCreate').p.TicketSource, 'WALK');
    });
    test('OrigTicketNo copies attachments only with OrigRefType', async () => {
        world.db.getErTicketCreate_Attachment = () => [{ AttachmentType: 'C', AttachmentUrl: 'u' }];
        await ok('set_er_ticket_create', { ...cx, OrigTicketNo: 'A1' });
        assert.ok(!fns().includes('setErTicketCreate_Attachment'));
        await ok('set_er_ticket_create', { ...cx, OrigTicketNo: 'A1', OrigRefType: 'ER' });
        query('setErTicketCreate_Attachment');
    });
    test('refused by the tool: name or address is missing, wrong contact method', async () => {
        for (const k of Object.keys(cx)) await invalid('set_er_ticket_create', { ...cx, [k]: '' });
        await invalid('set_er_ticket_create', { ...cx, CxContactMethod: 'SMS' });
    });
    test('the urls of files: only the storage of the company', async () => {
        const own = 'https://teststorage.blob.core.windows.net/earlyrepair7/a.jpg';
        for (const [k, type] of [['IssueImageUrl', 'C'], ['BosImageUrl', 'R'], ['SerialImageUrl', 'M']]) {
            await ok('set_er_ticket_create', { ...cx, [k]: own });
            const { p } = query('setAttachment_Insert');
            assert.deepEqual([p.AttachmentUrl, p.AttachmentType], [own, type]);
            for (const url of ['https://example.com/a.jpg', 'javascript:alert(1)', own.replace('earlyrepair7', 'earlyrepair8')])
                await refused('set_er_ticket_create', { ...cx, [k]: url }, 400, new RegExp(k + ' must be a file of the storage of your company'));
        }
    });
    test('refused: unknown technician, a date that does not exist, a long address', async () => {
        world.db.getUser_Exists = users.getUser_Exists;
        await refused('set_er_ticket_create', { ...cx, TechUserId: 999 }, 400, /TechUserId 999 is not a user of the company/);
        await refused('set_er_ticket_create', { ...cx, PurchaseDate: '2026-02-31' }, 400, /PurchaseDate is not a valid date/);
        await refused('set_er_ticket_create', { ...cx, CxAddress1: 'x'.repeat(81) }, 400, /CxAddress1.* 80 characters/);
        await ok('set_er_ticket_create', { ...cx, TechUserId: 5 });
        assert.equal(query('setErTicketCreate').p.TechUserId, 5);
    });
});

describe('set_er_ticket_update_all', () => {
    const saved = {
        CxFirstName: 'Jane', CxLastName: 'Doe', CxAddress1: '1 Main St', CxCity: 'Burbank', CxState: 'CA', CxZipCode: '91506', CxCellPhone: '8185550123',
        CxContactMethod: 'S', PurchaseDate: new Date('2025-01-02T00:00:00Z'), ProblemDesc: 'no ice'
    };
    beforeEach(() => { world.db.getErTicketUpdateAll_Current = p => p.TicketNo === 'NO' ? [] : [saved]; });
    test('only the sent fields change, an empty text clears', async () => {
        await ok('set_er_ticket_update_all', { TicketNo: 'A1', CxCellPhone: '818-555-9999', ProblemDesc: '', CxContactMethod: '' });
        const { p } = query('setErTicketUpdateAll');
        assert.deepEqual([p.CxCellPhone, p.ProblemDesc, p.CxContactMethod, p.CxFirstName, p.CxZipCode, dateOf(p.PurchaseDate)],
            ['8185559999', null, null, 'Jane', '91506', '2025-01-02']);
    });
    test('refused: not an ER ticket, nothing to change; the name and the address can not be cleared', async () => {
        await refused('set_er_ticket_update_all', { TicketNo: 'NO', Brand: 'LG' }, 404, /No Ticket Found: NO \(ER\)/);
        await refused('set_er_ticket_update_all', { TicketNo: 'A1' }, 400, /nothing to change/);
        for (const k of ['CxFirstName', 'CxLastName', 'CxAddress1', 'CxCity', 'CxState', 'CxZipCode']) await invalid('set_er_ticket_update_all', { TicketNo: 'A1', [k]: '' });
        await invalid('set_er_ticket_update_all', { TicketNo: 'A1', CxState: 'California' });
        await ok('set_er_ticket_update_all', { TicketNo: 'A1', CxAddress2: '' });
        await refused('set_er_ticket_update_all', { TicketNo: 'A1', PurchaseDate: '2026-02-31' }, 400, /PurchaseDate is not a valid date/);
        await refused('set_er_ticket_update_all', { TicketNo: 'A1', CxCity: 'x'.repeat(41) }, 400, /CxCity.* 40 characters/);
    });
});

describe('set_ss_ticket', () => {
    const saved = {
        SsStatus: 'ST025', ScheduleDate: new Date(day(1) + 'T00:00:00Z'), TimeSlotId: 3, StartTime4: '0800', ScheduleTime: '0800', EngineerCode: 'E5', AssignedAscNo: '0001',
        CxFirstName: 'Jane', CxLastName: 'Doe', SerialNo: 'S1'
    };
    const id = { TicketNo: '41' };
    const toSamsung = () => sent('N2.UpdateSO')[0][0];
    beforeEach(() => { world.db.getSsTicketInfo = p => p.TicketNo === 'NO' ? [] : [saved]; });
    test('only the sent fields change; Samsung gets the whole ticket with its saved status', async () => {
        assert.deepEqual(await ok('set_ss_ticket', { ...id, CxLastName: 'Smith' }), { TicketNo: '41', Saved: true });
        const so = toSamsung();
        assert.deepEqual([so.bpInfo.firstName, so.bpInfo.lastName, so.jobInfo.status, so.partList], ['Jane', 'Smith', 'ST025', undefined]);
        assert.equal(query('setPreset_UpdateRepairLog').p.ScheduleDate, null, 'the schedule is not touched');
        query('setBackgroundJob'); // the name is saved here by the next sync
        assert.doesNotMatch(query('setSsTicketExtra').sql, /CxLastName/);
    });
    // what the visit and Samsung get: the date, the time, the time slot
    const schedules = () => {
        const { p } = query('setPreset_UpdateRepairLog'), { scheduleDate, scheduleTime } = toSamsung().dateInfo;
        return [dateOf(p.ScheduleDate), p.StartTime4, p.TimeSlotId, scheduleDate, scheduleTime];
    };
    test('a new schedule with ScheduleTime: the slot that starts at that time; without a time the saved slot', async () => {
        for (const ScheduleTime of ['13:00', '1300']) {
            await ok('set_ss_ticket', { ...id, ScheduleDate: day(5), ScheduleTime });
            assert.deepEqual(schedules(), [day(5), '1300', null, day(5).replaceAll('-', ''), '130000']);
        }
        assert.match(query('setPreset_UpdateRepairLog').sql, /ts\.TimeSlotId = @TimeSlotId or \(@TimeSlotId is null and ts\.StartTime4 = @StartTime4\)/);
        await ok('set_ss_ticket', { ...id, ScheduleDate: day(5) });
        assert.deepEqual(schedules(), [day(5), '0800', 3, day(5).replaceAll('-', ''), '080000']);
        for (const ScheduleTime of ['', '25:00', '12:75']) await invalid('set_ss_ticket', { ...id, ScheduleDate: day(5), ScheduleTime });
        await invalid('set_ss_ticket', { ...id, ScheduleDate: '' });
        await refused('set_ss_ticket', { ...id, ScheduleDate: '2026-02-31' }, 400, /ScheduleDate is not a valid date/);
    });
    test('a new schedule with TimeSlotId: the time follows the slot, also without a new date', async () => {
        world.db.getTimeSlot = p => p.TimeSlotId === 4 ? [{ TimeSlotId: 4, StartTime4: '1300' }] : [];
        await ok('set_ss_ticket', { ...id, ScheduleDate: day(5), TimeSlotId: 4 });
        assert.deepEqual(schedules(), [day(5), '1300', 4, day(5).replaceAll('-', ''), '130000']);
        await ok('set_ss_ticket', { ...id, TimeSlotId: '4' });
        assert.deepEqual(schedules(), [day(1), '1300', 4, day(1).replaceAll('-', ''), '130000']);
        const no = async (args, message) => { await refused('set_ss_ticket', { ...id, ...args }, 400, message); assert.deepEqual(world.external, []); };
        await no({ TimeSlotId: 99 }, /TimeSlotId 99 is not a time slot of the company/);
        await no({ TimeSlotId: 4, ScheduleTime: '10:00' }, /is not the start of TimeSlotId 4/);
        world.db.getSsTicketInfo = () => [{ ...saved, ScheduleDate: null, TimeSlotId: null, StartTime4: null, ScheduleTime: null }];
        await no({ TimeSlotId: 4 }, /ScheduleDate is required/);
    });
    test('NoteInternal: the note of the current or the new visit, only when it is sent; Samsung does not get it', async () => {
        await ok('set_ss_ticket', { ...id, NoteInternal: 'gate code 12' });
        let { p } = query('setRepairLogNote');
        assert.deepEqual([p.NoteInternal, p.RepairLogId], ['gate code 12', null]);
        assert.ok(!JSON.stringify(world.external).includes('gate code'));
        await ok('set_ss_ticket', { ...id, NoteInternal: '' });
        assert.equal(query('setRepairLogNote').p.NoteInternal, null);
        await ok('set_ss_ticket', { ...id, CxLastName: 'Smith' });
        assert.ok(!fns().includes('setRepairLogNote'));
        world.db.getPreset_NeedNewRepairLog = () => [{}];
        await ok('set_ss_ticket', { ...id, ScheduleDate: day(5), NoteInternal: 'second visit' });
        assert.equal(query('setRepairLogNote').p.RepairLogId, query('setPreset_NewRepairLog').p.RepairLogId);
        await invalid('set_ss_ticket', { ...id, NoteInternal: 'x'.repeat(1025) });
    });
    test('a new date after a past visit adds a visit', async () => {
        world.db.getPreset_NeedNewRepairLog = () => [{}];
        await ok('set_ss_ticket', { ...id, ScheduleDate: day(5) });
        query('setPreset_NewRepairLog');
    });
    test('Samsung refuses: 400, and nothing is saved here (only a sync is requested)', async () => {
        world.answer['N2.UpdateSO'] = { code: '9', message: 'date not allowed' };
        const r = await call('set_ss_ticket', { ...id, ScheduleDate: day(5), EngineerNo: 'E6', NoteInternal: 'x' });
        assert.equal(world.last.status, 400);
        assert.match(r.text, /sync to Samsung \(SS\) failed, so the changes were not saved: date not allowed/);
        assert.deepEqual(fns().filter(f => f.startsWith('set')), ['setBackgroundJob']);
    });
    test('Samsung can not be called: 400, and nothing is saved here (only a sync is requested)', async () => {
        world.answer['N2.UpdateSO'] = new Error('ECONNRESET');
        const r = await call('set_ss_ticket', { ...id, ScheduleDate: day(5) });
        assert.equal(world.last.status, 400);
        assert.match(r.text, /sync to Samsung \(SS\) failed, so the changes were not saved: Samsung could not be called/);
        assert.deepEqual(fns().filter(f => f.startsWith('set')), ['setBackgroundJob']);
    });
    test('Samsung accepts, but the visit is not saved: the AI gets that message', async () => {
        world.db.setPreset_UpdateRepairLog = () => { throw new Error('db'); };
        const r = await call('set_ss_ticket', { ...id, ScheduleDate: day(5) });
        assert.equal(world.last.status, 500);
        assert.match(r.text, /Samsung accepted the ticket, but the visit was not saved/);
    });
    test('PurchaseDate is sent to Samsung when it is new', async () => {
        await ok('set_ss_ticket', { ...id, PurchaseDate: '2026-01-02' });
        assert.equal(toSamsung().modelInfo.purchaseDate, '20260102');
        await ok('set_ss_ticket', { ...id, CxLastName: 'Smith' });
        assert.ok(!('purchaseDate' in toSamsung().modelInfo));
    });
    test('EngineerNo: a new code changes the technician of the visit, an empty one keeps the engineer', async () => {
        world.db.getCompany = () => [{ SsBeYn: 'Y' }];
        await ok('set_ss_ticket', { ...id, EngineerNo: 'E6' });
        assert.equal(toSamsung().engineerId, 'E6');
        assert.equal(query('setRepairLogTechUserId').p.Engineer, 'E6');
        await ok('set_ss_ticket', { ...id, EngineerNo: '' });
        assert.equal(toSamsung().engineerId, 'E5');
        assert.ok(!fns().includes('setRepairLogTechUserId'));
    });
    test('a completed ticket needs the defect and repair codes', async () => {
        const codes = { DefectCode: 'D', DefectDesc: 'd', RepairCode: 'R', RepairDesc: 'r' };
        for (const SsStatus of ['ST035', 'ST040']) {
            world.db.getSsTicketInfo = () => [{ ...saved, SsStatus, ...codes }];
            for (const k of Object.keys(codes)) await refused('set_ss_ticket', { ...id, [k]: '' }, 400, /Please input/);
            await ok('set_ss_ticket', { ...id, RepairDesc: 'new' });
        }
    });
    test('refused: not a Samsung ticket, nothing to change', async () => {
        await refused('set_ss_ticket', { TicketNo: 'NO', CxLastName: 'x' }, 404, /No Ticket Found: NO \(SS\)/);
        await refused('set_ss_ticket', id, 400, /nothing to change/);
    });
});

// OAuth (2026-12-11): the claude.ai connector finds the login through the metadata and the 401, and refreshes on invalid_token
describe('oauth', () => {
    const base = `http://127.0.0.1:${PORT}`;
    const initialize = token => fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })
    });
    test('the protected resource metadata names ErApi as the authorization server', async () => {
        for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
            const m = await (await fetch(base + p)).json();
            assert.equal(m.resource, 'https://mcp.earlyrepair.com/mcp');
            assert.deepEqual(m.authorization_servers, [new URL(erApi.url).origin]);
        }
    });
    test('no token: 401 with the place of the metadata', async () => {
        const r = await initialize();
        assert.equal(r.status, 401);
        assert.equal(r.headers.get('www-authenticate'), 'Bearer resource_metadata="https://mcp.earlyrepair.com/.well-known/oauth-protected-resource/mcp"');
    });
    test('a token that ErApi refuses: 401 invalid_token (the client refreshes it), and no tool is listed', async () => {
        const r = await initialize('expired');
        assert.equal(r.status, 401);
        assert.match(r.headers.get('www-authenticate'), /error="invalid_token"/);
    });
    test('a valid token is checked once, then kept for a minute', async () => {
        world.tokenChecks = 0;
        assert.equal((await initialize('valid-1')).status, 200);
        assert.equal((await initialize('valid-1')).status, 200);
        assert.equal(world.tokenChecks, 1);
    });
});
