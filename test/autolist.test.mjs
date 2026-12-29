// autoList: the hourly tick lists tools of pinned pages that have no row yet, skips what jsonb can't store, and reports it.
import { createHash } from 'node:crypto';
import { neonSource } from '../src/neon-source.mjs';
import { createRunner } from '../src/runner.mjs';

let fails = 0, n = 0;
const ok = (c, m) => { n++; if (!c) { fails++; console.log('FAIL', m); } };
const tool = (id, out) => ({ id, name: id, version: '1.0.0', set: 7, setName: 'Test', specs: ['x'], inputSchema: {}, outputSchema: {}, credit: 'c', example: { input: {}, output: out } });
const text = JSON.stringify({ manifest: { tools: [tool('fgt.t.good', { ok: true }), tool('fgt.t.zero', { s: '\0' })] } });
const page = { page_url: 'https://claude.ai/artifact/AbCdEf123', sha256: createHash('sha256').update(text).digest('hex'), commit: 'a'.repeat(40), path: 'pages/AbCdEf123.json' };
let pages = [page], sent = null;
globalThis.fetch = async (url, init) => {
  const { query, params } = JSON.parse(init.body);
  if (/not exists/.test(query)) return Response.json({ rows: [{ j: JSON.stringify(pages) }] });
  if (/insert into public.finister_tools/.test(query)) { sent = JSON.parse(params[0]); return Response.json({ rows: sent.map(r => ({ tool_id: r.tool_id })) }); }
  throw new Error('unexpected query');
};
const src = neonSource({ DATABASE_URL: 'postgresql://u:p@ep-x.us-east-2.aws.neon.tech/db' }, async () => new Response(text));
let r = await src.autoList();
ok(r.added === 1 && sent.length === 1 && sent[0].tool_id === 'fgt.t.good' && sent[0].page_url === page.page_url, 'adds the storable tool');
ok(r.skipped.length === 1 && r.skipped[0].id === 'fgt.t.zero', 'reports the one jsonb cannot store');
pages = [{ ...page, sha256: '0'.repeat(64) }]; sent = null;
r = await src.autoList();
ok(sent === null && r.added === 0 && r.skipped.length === 1, 'a page that does not match its pin adds nothing');

const state = { tools: new Map(), pages: [], keys: [], testedAt: 'now', tests: { passed: 0, failed: 0, untested: 0, failing: [] } };
const tick = async (autoPin, autoList) => { let saved; const app = createRunner({ state: null, ready: async () => state, check: async () => state }, {}, () => {}, { autoPin, autoList, recordCheck: async (k, o, d) => { saved = d; } }); const res = await (await app.fetch(new Request('http://localhost/v1/tick', { method: 'POST' }))).json(); return { res, saved }; };
let t = await tick(async () => ({ listed: 1, pinned: 0 }), async () => ({ added: 5, skipped: [] }));
ok(t.res.ok && t.saved.pins.listed_tools === 5, 'the tick records how many tools it listed');
t = await tick(async () => ({ stale: true }), async () => { throw new Error('should not run'); });
ok(!t.saved.pins.list_error, 'a stale main lists nothing');
t = await tick(async () => ({ listed: 1, pinned: 0 }), async () => { throw new Error('database answered 500'); });
ok(t.res.ok && /500/.test(t.saved.pins.list_error), 'a listing failure is recorded and the tick goes on');
console.log(`${n - fails} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
