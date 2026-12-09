// The scheduled tick: a fresh instance skips reading the tool list when nothing changed since the last full tick,
// and the keyed end-to-end check on the tick runs inside this instance instead of over the public address.
import assert from 'node:assert';
import { randomBytes, createHash } from 'node:crypto';
import { createRunner } from '../src/runner.mjs';
import { createStore } from '../src/store.mjs';
import { localSource } from './local-source.mjs';

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, String(e.stack || e.message).slice(0, 400)); } }

const key = randomBytes(24).toString('base64url');
const env = { RUNNER_KEY_SHA256: createHash('sha256').update(key).digest('hex') };
const checks = []; // what recordCheck saved, newest last
let sigNow = 'rows-1:pages-1';

// A fresh instance: its own store, counting how often the whole tool list is read.
function instance() {
  const src = localSource();
  let reads = 0;
  const source = { ...src, rows: async () => { reads++; return src.rows(); }, signature: async () => ({ data: sigNow, keys: [] }) };
  const store = createStore(source);
  const app = createRunner(store, env, () => {}, {
    testKey: async () => key,
    recordCheck: async (kind, ok, detail) => { checks.push({ kind, ok, detail, at: new Date().toISOString() }); },
    signature: source.signature,
    lastTick: async () => { const f = checks.filter(x => x.kind === 'tick' && x.detail.sig).at(-1); return f ? { at: f.at, ok: f.ok, sig: f.detail.sig } : null; },
  });
  return { tick: async () => (await app.fetch(new Request('http://local/v1/tick', { method: 'POST' }))).json(), reads: () => reads };
}

const realFetch = globalThis.fetch;
let netCalls = 0;
globalThis.fetch = async (...a) => { netCalls++; return realFetch(...a); };

await t('first tick with no history reads the tool list, runs the keyed check in process, and records its signature', async () => {
  const i = instance();
  const j = await i.tick();
  assert.equal(j.quiet, undefined);
  assert.equal(i.reads(), 1);
  assert.equal(j.keyed.ok, true, JSON.stringify(j.keyed).slice(0, 400));
  assert.equal(netCalls, 0, 'no calls over the network');
  assert.equal(checks.at(-1).detail.sig, sigNow);
  assert.equal(checks.at(-1).ok, true);
});
await t('a fresh instance with nothing changed skips the tool list', async () => {
  const i = instance();
  const j = await i.tick();
  assert.equal(j.quiet, true);
  assert.equal(i.reads(), 0);
  assert.equal(checks.at(-1).detail.quiet, true);
  assert.equal(checks.at(-1).detail.sig, undefined, 'a quiet tick is never taken as a full one');
});
await t('a warm instance still does the full tick', async () => {
  const i = instance();
  await i.tick(); // quiet
  const store = createStore(localSource());
  await store.ready();
  const app = createRunner(store, env, () => {}, { recordCheck: async (kind, ok, detail) => { checks.push({ kind, ok, detail, at: new Date().toISOString() }); },
    signature: async () => ({ data: sigNow }), lastTick: async () => ({ at: new Date().toISOString(), ok: true, sig: sigNow }) });
  const j = await (await app.fetch(new Request('http://local/v1/tick', { method: 'POST' }))).json();
  assert.equal(j.quiet, undefined); assert.ok(j.selftest.passed > 0);
});
await t('a changed tool list brings back the full tick', async () => {
  sigNow = 'rows-2:pages-1';
  const i = instance();
  const j = await i.tick();
  assert.equal(j.quiet, undefined); assert.equal(i.reads(), 1); assert.equal(checks.at(-1).detail.sig, 'rows-2:pages-1');
});
await t('a failed last full tick brings back the full tick', async () => {
  checks.push({ kind: 'tick', ok: false, detail: { sig: sigNow }, at: new Date().toISOString() });
  const i = instance();
  const j = await i.tick();
  assert.equal(j.quiet, undefined); assert.equal(i.reads(), 1);
});
await t('a full tick older than six hours brings back the full tick', async () => {
  checks.push({ kind: 'tick', ok: true, detail: { sig: sigNow }, at: new Date(Date.now() - 6 * 3600000 - 1000).toISOString() });
  const i = instance();
  const j = await i.tick();
  assert.equal(j.quiet, undefined); assert.equal(i.reads(), 1);
});
await t('new page pins bring back the full tick', async () => {
  const src = localSource();
  let reads = 0;
  const store = createStore({ ...src, rows: async () => { reads++; return src.rows(); } });
  const app = createRunner(store, env, () => {}, { autoPin: async () => ({ pinned: 2 }), recordCheck: async () => {},
    signature: async () => ({ data: sigNow }), lastTick: async () => ({ at: new Date().toISOString(), ok: true, sig: sigNow }) });
  const j = await (await app.fetch(new Request('http://local/v1/tick', { method: 'POST' }))).json();
  assert.equal(j.quiet, undefined); assert.equal(reads, 1);
});

globalThis.fetch = realFetch;
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
