// Calls the runner the way a client would (in process): auth, list, describe, every example, MCP.
import assert from 'node:assert';
import { randomBytes, createHash } from 'node:crypto';
import { createRunner, LIMITS } from '../src/runner.mjs';
LIMITS.perMinute = 10000; // the suite runs every tool in under a minute
import { createStore } from '../src/store.mjs';
import { localSource } from './local-source.mjs';

const base = process.env.RUNNER_URL; // when set, test the live deployment instead
const key = process.env.TEST_KEY || randomBytes(24).toString('base64url');
const logs = [];
const store = createStore(localSource());
const app = base ? null : createRunner(store, { RUNNER_KEY_SHA256: createHash('sha256').update(key).digest('hex') }, (o) => logs.push(o));
const call = (path, init = {}) => base ? fetch(base.replace(/\/$/, '') + path, init) : app.fetch(new Request('http://local' + path, init));
const auth = { authorization: 'Bearer ' + key };
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, String(e.message).slice(0, 300)); } }

const tools = (await store.ready()).tools;
await t('health', async () => { const r = await call('/v1/health'); assert.equal(r.status, 200); const j = await r.json(); assert.equal(j.tools, tools.size); });
await t('list needs key', async () => { assert.equal((await call('/v1/tools')).status, 401); });
await t('wrong key refused', async () => { assert.equal((await call('/v1/tools', { headers: { authorization: 'Bearer nope' } })).status, 401); });
await t('list', async () => { const j = await (await call('/v1/tools', { headers: auth })).json(); assert.equal(j.count, tools.size); });
await t('search', async () => { const j = await (await call('/v1/tools?q=iban', { headers: auth })).json(); assert.ok(j.tools.some(x => x.id === 'fgt.set44.check-digit-desk')); });
await t('describe', async () => { const j = await (await call('/v1/tools/fgt.set47.metar', { headers: auth })).json(); assert.ok(j.tool.inputSchema); });
await t('bad input is a 400', async () => { const r = await call('/v1/tools/fgt.set47.metar/run', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '[1]' }); assert.equal(r.status, 400); });
await t('unknown tool', async () => { const r = await call('/v1/tools/fgt.set99.none/run', { method: 'POST', headers: auth, body: '{}' }); assert.equal(r.status, 404); });
for (const [id, tool] of tools) {
  await t('run ' + id, async () => {
    const r = await call(`/v1/tools/${id}/run`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(tool.meta.example.input) });
    const j = await r.json();
    assert.equal(r.status, 200, JSON.stringify(j).slice(0, 300));
    assert.deepStrictEqual(j.result, tool.meta.example.output);
  });
}
const mcpHeaders = { ...auth, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
const rpc = async (method, params, id = 1) => (await call('/mcp', { method: 'POST', headers: mcpHeaders, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) })).json();
await t('mcp needs key', async () => { assert.equal((await call('/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401); });
await t('mcp initialize', async () => { const j = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }); assert.equal(j.result.serverInfo.name, 'finister-tools'); });
await t('mcp tools/list', async () => { const j = await rpc('tools/list', {}); assert.deepStrictEqual(j.result.tools.map(x => x.name).sort(), ['describe_tool', 'run_tool', 'search_tools']); });
await t('mcp search_tools', async () => { const j = await rpc('tools/call', { name: 'search_tools', arguments: { query: 'morse' } }); assert.ok(j.result.structuredContent.tools.some(x => x.id === 'fgt.set47.morse')); });
await t('mcp run_tool', async () => { const ex = tools.get('fgt.set44.check-digit-desk').meta.example; const j = await rpc('tools/call', { name: 'run_tool', arguments: { id: 'fgt.set44.check-digit-desk', input: ex.input } }); assert.deepStrictEqual(j.result.structuredContent.result, ex.output); });
if (!base) await t('tick reruns and reports', async () => { const j = await (await call('/v1/tick', { method: 'POST' })).json(); assert.equal(j.selftest.failed, 0); assert.equal(j.selftest.passed, tools.size); });
await t('robots.txt answers', async () => { assert.equal((await call('/robots.txt')).status, 200); });
if (!base) await t('logs hold no inputs', async () => { const s = JSON.stringify(logs); assert.ok(!s.includes('GB82') && !s.includes(key)); assert.ok(logs.length > 0); });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
