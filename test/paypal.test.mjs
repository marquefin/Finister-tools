// PayPal notifications: nothing is applied unless PayPal confirms the signature, and failures answer non-2xx.
import assert from 'node:assert';
import { createRunner } from '../src/runner.mjs';
import { createStore } from '../src/store.mjs';
import { paypalVerifier } from '../src/paypal.mjs';
import { localSource } from './local-source.mjs';

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, String(e.message).slice(0, 300)); } }

const raw = '{"id":"WH-1","event_type":"PAYMENT.CAPTURE.COMPLETED","resource":{"id":"C1","amount":{"value":"10.00","currency_code":"USD"}}}';
const hdrs = { 'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api.paypal.com/cert', 'paypal-transmission-id': 'tid', 'paypal-transmission-sig': 'sig', 'paypal-transmission-time': '2026-12-01T00:00:00Z' };

// The verifier, against a fake PayPal API.
const calls = [];
const fakePaypal = (status = 'SUCCESS') => async (url, init) => {
  calls.push({ url, init });
  if (url.endsWith('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 32400 }));
  return new Response(JSON.stringify({ verification_status: status }));
};
await t('not configured gives no verifier', async () => { assert.equal(paypalVerifier({}), null); });
const env = { PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'sec', PAYPAL_WEBHOOK_ID: 'WHID' };
await t('verify sends the event verbatim with the webhook id', async () => {
  const v = paypalVerifier(env, fakePaypal());
  assert.equal(await v.verify((n) => hdrs[n], raw), true);
  const body = calls.at(-1).init.body;
  assert.ok(body.endsWith('"webhook_event":' + raw + '}'));
  assert.equal(JSON.parse(body).webhook_id, 'WHID');
  assert.ok(calls.at(-1).url.startsWith('https://api-m.sandbox.paypal.com/'));
  assert.equal(calls.at(-1).init.headers.Authorization, 'Bearer tok');
});
await t('live env uses the live API', async () => { const v = paypalVerifier({ ...env, PAYPAL_ENV: 'live' }, fakePaypal()); await v.verify((n) => hdrs[n], raw); assert.ok(calls.at(-1).url.startsWith('https://api-m.paypal.com/')); });
await t('token is reused', async () => { calls.length = 0; const v = paypalVerifier(env, fakePaypal()); await v.verify((n) => hdrs[n], raw); await v.verify((n) => hdrs[n], raw); assert.equal(calls.filter(c => c.url.endsWith('/token')).length, 1); });
await t('failed verification is false', async () => { const v = paypalVerifier(env, fakePaypal('FAILURE')); assert.equal(await v.verify((n) => hdrs[n], raw), false); });
await t('missing headers is false without calling PayPal', async () => { calls.length = 0; const v = paypalVerifier(env, fakePaypal()); assert.equal(await v.verify(() => undefined, raw), false); assert.equal(calls.length, 0); });

// The route.
const store = createStore(localSource());
const applied = [];
let verdict = true, verifyThrows = false, applyThrows = false;
const pp = { verifier: { verify: async () => { if (verifyThrows) throw new Error('down'); return verdict; } }, apply: async (e) => { if (applyThrows) throw new Error('db'); applied.push(e.id); return 'added'; } };
const app = createRunner(store, {}, () => {}, { paypal: pp });
const off = createRunner(store, {}, () => {}, {});
const post = (a, body) => a.fetch(new Request('http://local/v1/paypal/webhook', { method: 'POST', headers: { 'content-type': 'application/json', ...hdrs }, body }));
await t('off when not set up', async () => { assert.equal((await post(off, raw)).status, 503); });
await t('confirmed event is applied', async () => { const r = await post(app, raw); assert.equal(r.status, 200); assert.deepStrictEqual(applied, ['WH-1']); });
await t('unconfirmed event is refused and not applied', async () => { verdict = false; assert.equal((await post(app, raw)).status, 400); verdict = true; assert.equal(applied.length, 1); });
await t('PayPal unreachable is a 503 and not applied', async () => { verifyThrows = true; assert.equal((await post(app, raw)).status, 503); verifyThrows = false; assert.equal(applied.length, 1); });
await t('database failure is a 500 so PayPal resends', async () => { applyThrows = true; assert.equal((await post(app, raw)).status, 500); applyThrows = false; });
await t('bad JSON is a 400', async () => { assert.equal((await post(app, '{')).status, 400); });
await t('non-event is a 400', async () => { assert.equal((await post(app, '{"a":1}')).status, 400); });
await t('oversized is a 413', async () => { assert.equal((await post(app, JSON.stringify({ id: 'x', event_type: 'y', pad: 'z'.repeat(300000) }))).status, 413); });
// Settings kept in the database instead of the environment.
let settingsRow = null, settingsReads = 0;
const fromDb = createRunner(store, {}, () => {}, { paypal: { settings: async () => { settingsReads++; return settingsRow; }, apply: async () => 'added', fetch: fakePaypal() } });
await t('no settings row: off', async () => { assert.equal((await post(fromDb, raw)).status, 503); });
const fromDb2 = createRunner(store, {}, () => {}, { paypal: { settings: async () => ({ client_id: 'id', client_secret: 'sec', webhook_id: 'WHID', env: 'live' }), apply: async () => 'added', fetch: fakePaypal() } });
await t('settings row: on, verified with the live API', async () => { calls.length = 0; const r = await post(fromDb2, raw); assert.equal(r.status, 200); assert.ok(calls.at(-1).url.startsWith('https://api-m.paypal.com/')); assert.equal(JSON.parse(calls.at(-1).init.body).webhook_id, 'WHID'); });
await t('settings row: unsigned is refused', async () => { assert.equal((await fromDb2.fetch(new Request('http://local/v1/paypal/webhook', { method: 'POST', body: raw }))).status, 400); });
await t('settings are read at most once a minute', async () => { settingsReads = 0; await post(fromDb, raw); await post(fromDb, raw); assert.equal(settingsReads, 0); });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
