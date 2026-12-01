// Per-buyer keys: the runner looks a buyer key up by its hash, charges each run, refuses revoked, expired,
// unknown and empty keys, gives credits back when the runner itself fails, and keeps owner keys unmetered.
import assert from 'node:assert';
import { randomBytes, createHash } from 'node:crypto';
import { createRunner, LIMITS } from '../src/runner.mjs';
LIMITS.perMinute = 10000;
import { createStore } from '../src/store.mjs';
import { localSource } from './local-source.mjs';

const hex = (k) => createHash('sha256').update(k).digest('hex');
const owner = randomBytes(24).toString('base64url');
const mk = () => 'fin_' + randomBytes(32).toString('hex');
const alice = mk(), revoked = mk(), expired = mk(), broke = mk();

// A stand-in for the runner_* SQL functions in sql/001_buyer_keys.sql, with the same answers.
const db = new Map([
  [hex(alice), { label: hex(alice).slice(0, 8), plan: 'free', status: 'active', monthly: 3, used: 0, balance: 1 }],
  [hex(revoked), { label: 'r', plan: 'free', status: 'revoked', monthly: 3, used: 0, balance: 0 }],
  [hex(expired), { label: 'e', plan: 'free', status: 'active', expired: true, monthly: 3, used: 0, balance: 0 }],
  [hex(broke), { label: 'b', plan: 'credits', status: 'active', monthly: 0, used: 0, balance: 0 }],
]);
let down = false, lookups = 0;
const view = (k) => ({ label: k.label, plan: k.plan, status: k.status, monthlyLeft: k.monthly - k.used, balance: k.balance });
const buyers = {
  async status(h) { lookups++; if (down) throw new Error('db down'); const k = db.get(h); if (!k) return { ok: false, code: 'E_UNKNOWN_KEY' }; if (k.status !== 'active') return { ok: false, code: 'E_KEY_REVOKED', key: view(k) }; if (k.expired) return { ok: false, code: 'E_KEY_EXPIRED', key: view(k) }; return { ok: true, code: null, key: view(k) }; },
  async charge(h, n) {
    if (down) throw new Error('db down');
    const s = await this.status(h); if (!s.ok) return s;
    const k = db.get(h); const m = Math.min(n, k.monthly - k.used); const b = n - m;
    if (b > k.balance) return { ok: false, code: 'E_NO_CREDITS', monthlyLeft: k.monthly - k.used, balance: k.balance, renews: '2027-01-01' };
    k.used += m; k.balance -= b;
    return { ok: true, label: k.label, plan: k.plan, fromMonthly: m, fromBalance: b, periodStart: '2026-12-01', monthlyLeft: k.monthly - k.used, balance: k.balance };
  },
  async refund(h, c) { const k = db.get(h); k.used -= c.fromMonthly; k.balance += c.fromBalance; return true; },
};

const store = createStore(localSource());
let failNext = null; // 'timeout' or 'runtime' makes the next run fail inside the runner
const realExec = store.exec.bind(store);
store.exec = async (...a) => { const f = failNext; failNext = null; if (f === 'timeout') return { error: 'E_TIMEOUT' }; if (f === 'runtime') return { error: 'E_RUNTIME' }; return realExec(...a); };
const app = createRunner(store, { RUNNER_KEY_SHA256: hex(owner) }, () => {}, { buyers });
const call = (path, key, init = {}) => app.fetch(new Request('http://local' + path, { ...init, headers: { ...(init.headers || {}), ...(key ? { authorization: 'Bearer ' + key } : {}) } }));
const tools = (await store.ready()).tools;
const id = 'fgt.set44.check-digit-desk';
const ex = tools.get(id).meta.example;
const run = (key, body = JSON.stringify(ex.input)) => call(`/v1/tools/${id}/run`, key, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
const A = db.get(hex(alice));

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, String(e.message).slice(0, 300)); } }

await t('buyer key lists tools', async () => { assert.equal((await call('/v1/tools', alice)).status, 200); });
await t('listing is free', async () => { assert.equal(A.used, 0); });
await t('buyer run is charged and reports usage', async () => { const r = await run(alice); const j = await r.json(); assert.equal(r.status, 200); assert.deepStrictEqual(j.result, ex.output); assert.deepStrictEqual(j.usage, { monthlyLeft: 2, balance: 1 }); assert.equal(A.used, 1); });
await t('bad input is not charged', async () => { assert.equal((await run(alice, '[1]')).status, 400); assert.equal(A.used, 1); });
await t('runner timeout is given back', async () => { failNext = 'timeout'; assert.equal((await run(alice)).status, 504); assert.equal(A.used, 1); });
await t('runner failure is given back', async () => { failNext = 'runtime'; assert.equal((await run(alice)).status, 500); assert.equal(A.used, 1); });
await t('monthly credits then balance', async () => { await run(alice); await run(alice); assert.equal(A.used, 3); const j = await (await run(alice)).json(); assert.deepStrictEqual(j.usage, { monthlyLeft: 0, balance: 0 }); });
await t('out of credits is a 402', async () => { const r = await run(alice); const j = await r.json(); assert.equal(r.status, 402); assert.equal(j.errors[0].code, 'E_NO_CREDITS'); });
await t('mcp run_tool is charged too', async () => { A.balance = 1; const r = await call('/mcp', alice, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_tool', arguments: { id, input: ex.input } } }) }); const j = await r.json(); assert.deepStrictEqual(j.result.structuredContent.result, ex.output); assert.equal(A.balance, 0); });
await t('usage shows the key', async () => { const j = await (await call('/v1/usage', alice)).json(); assert.equal(j.key.monthlyLeft, 0); assert.equal(j.key.plan, 'free'); });
await t('owner key is unmetered', async () => { const r = await run(owner); const j = await r.json(); assert.equal(r.status, 200); assert.equal(j.usage, undefined); const u = await (await call('/v1/usage', owner)).json(); assert.equal(u.key.plan, 'owner'); });
await t('revoked key refused', async () => { const r = await call('/v1/tools', revoked); assert.equal(r.status, 403); assert.equal((await r.json()).errors[0].code, 'E_KEY_REVOKED'); });
await t('expired key refused', async () => { const r = await call('/v1/tools', expired); assert.equal(r.status, 403); assert.equal((await r.json()).errors[0].code, 'E_KEY_EXPIRED'); });
await t('unknown key refused', async () => { assert.equal((await call('/v1/tools', mk())).status, 401); });
await t('no key refused', async () => { assert.equal((await call('/v1/tools')).status, 401); });
await t('empty credits pack is a 402', async () => { assert.equal((await run(broke)).status, 402); });
await t('key turned off after lookup is refused on its next run', async () => { A.balance = 5; await call('/v1/tools', alice); A.status = 'revoked'; const r = await run(alice); assert.equal(r.status, 403); A.status = 'active'; });
await t('database down fails closed', async () => { down = true; const fresh = mk(); assert.equal((await call('/v1/tools', fresh)).status, 503); assert.equal((await run(alice)).status, 503); down = false; });
await t('lookups are cached', async () => { const k = mk(); db.set(hex(k), { label: 'c', plan: 'free', status: 'active', monthly: 9, used: 0, balance: 0 }); const before = lookups; for (let i = 0; i < 5; i++) await call('/v1/tools', k); assert.equal(lookups - before, 1); });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
