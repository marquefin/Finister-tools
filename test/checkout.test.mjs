// Checkout: page served with a strict CSP, plans only when PayPal is set up, and a key only for a subscription
// PayPal itself says is ACTIVE, handed over once.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRunner } from '../src/runner.mjs';
import { createStore } from '../src/store.mjs';
import { paypalVerifier } from '../src/paypal.mjs';
import { localSource } from './local-source.mjs';

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.log('FAIL', name, String(e.message).slice(0, 300)); } }

const html = readFileSync(new URL('../src/checkout.html', import.meta.url), 'utf8');
const store = createStore(localSource());
const plans = [{ plan: 'starter', name: 'Starter', price: '9', paypal_plan_id: 'P-STARTER1' }];
const subs = { 'I-ACTIVE01': { status: 'ACTIVE', plan_id: 'P-STARTER1', buyer: 'a@example.com' }, 'I-PENDING1': { status: 'APPROVAL_PENDING', plan_id: 'P-STARTER1', buyer: '' }, 'I-OTHERPLN': { status: 'ACTIVE', plan_id: 'P-NOTSOLD1', buyer: '' } };
const issued = new Map(), claimArgs = [];
const claim = async (id, planId, status, buyer) => {
  claimArgs.push({ id, planId, status, buyer });
  const p = plans.find(x => x.paypal_plan_id === planId);
  if (!p) return { state: 'unknown_plan' };
  if (issued.has(id)) return { state: 'issued', key: null, label: 'abcd1234', plan: p.plan };
  if (status !== 'ACTIVE') return { state: 'pending', plan: p.plan };
  issued.set(id, true); return { state: 'new', key: 'fin_' + 'k'.repeat(64), label: 'abcd1234', plan: p.plan };
};
let paypalDown = false;
const verifier = { env: 'live', clientId: 'CLIENTID', verify: async () => true, signIn: async () => true,
  subscription: async (id) => { if (paypalDown) throw new Error('down'); return subs[id] || null; } };
const logs = [];
const app = createRunner(store, {}, (o) => logs.push(o), { paypal: { verifier, apply: async () => 'ok' }, checkout: { html, plans: async () => plans, claim } });
const off = createRunner(store, {}, () => {}, { paypal: { settings: async () => null, apply: async () => 'ok' }, checkout: { html, plans: async () => plans, claim } });
const none = createRunner(store, {}, () => {}, {});
const get = (a, path) => a.fetch(new Request('http://local' + path));
const post = (a, body, ip = '1.2.3.4') => a.fetch(new Request('http://local/v1/checkout/claim', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) }));

await t('page is served with a CSP that allows its own script by hash and PayPal', async () => {
  const r = await get(app, '/checkout'); assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /script-src 'sha256-[A-Za-z0-9+/=]+' https:\/\/www\.paypal\.com/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(await r.text(), /Runner checkout/);
});
await t('no page where checkout is not set up', async () => { assert.equal((await get(none, '/checkout')).status, 404); });
await t('config gives the client id and plans when PayPal is on', async () => {
  const j = await (await get(app, '/v1/checkout/config')).json();
  assert.equal(j.client_id, 'CLIENTID'); assert.equal(j.plans.length, 1); assert.equal(JSON.stringify(j).includes('secret'), false);
});
await t('config has no plans while PayPal is off', async () => { const j = await (await get(off, '/v1/checkout/config')).json(); assert.equal(j.client_id, null); assert.deepStrictEqual(j.plans, []); });
await t('claim is refused while PayPal is off', async () => { assert.equal((await post(off, { subscription_id: 'I-ACTIVE01' })).status, 503); });
await t('bad id is a 400', async () => { assert.equal((await post(app, { subscription_id: 'nope' })).status, 400); assert.equal((await post(app, {})).status, 400); });
await t('unknown subscription is a 404 and nothing is claimed', async () => { claimArgs.length = 0; assert.equal((await post(app, { subscription_id: 'I-NOSUCH01' })).status, 404); assert.equal(claimArgs.length, 0); });
await t('PayPal unreachable is a 503', async () => { paypalDown = true; assert.equal((await post(app, { subscription_id: 'I-ACTIVE01' })).status, 503); paypalDown = false; });
await t('pending subscription gives no key', async () => { const j = await (await post(app, { subscription_id: 'I-PENDING1' })).json(); assert.equal(j.status, 'pending'); assert.equal(j.key, undefined); });
await t('plan not sold here is a 400', async () => { assert.equal((await post(app, { subscription_id: 'I-OTHERPLN' })).status, 400); });
await t('active subscription gets its key once, using what PayPal says', async () => {
  logs.length = 0; claimArgs.length = 0;
  const j = await (await post(app, { subscription_id: 'I-ACTIVE01', status: 'ACTIVE', plan_id: 'P-FAKE' })).json();
  assert.equal(j.status, 'active'); assert.match(j.key, /^fin_/); assert.equal(j.plan_name, 'Starter');
  assert.deepStrictEqual(claimArgs[0], { id: 'I-ACTIVE01', planId: 'P-STARTER1', status: 'ACTIVE', buyer: 'a@example.com' });
  assert.equal(JSON.stringify(logs).includes('fin_'), false);
  const again = await (await post(app, { subscription_id: 'I-ACTIVE01' })).json();
  assert.equal(again.status, 'active'); assert.equal(again.key, null);
});
await t('claims are rate limited per address', async () => {
  const a = createRunner(store, {}, () => {}, { paypal: { verifier, apply: async () => 'ok' }, checkout: { html, plans: async () => plans, claim } });
  let last; for (let i = 0; i < 21; i++) last = await post(a, { subscription_id: 'I-NOSUCH01' }, '9.9.9.9');
  assert.equal(last.status, 429);
  assert.equal((await post(a, { subscription_id: 'I-NOSUCH01' }, '8.8.8.8')).status, 404);
});
// The PayPal client's subscription lookup and sign-in, against a fake PayPal.
const calls = [];
const fake = async (url, init) => { calls.push(url);
  if (url.endsWith('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 32400 }));
  if (url.endsWith('/I-ACTIVE01')) return new Response(JSON.stringify({ status: 'ACTIVE', plan_id: 'P-STARTER1', subscriber: { email_address: 'a@example.com' } }));
  return new Response('{}', { status: 404 }); };
const v = paypalVerifier({ PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'sec', PAYPAL_WEBHOOK_ID: 'W', PAYPAL_ENV: 'live' }, fake);
await t('client reads a subscription from the live API', async () => { assert.deepStrictEqual(await v.subscription('I-ACTIVE01'), { status: 'ACTIVE', plan_id: 'P-STARTER1', buyer: 'a@example.com' }); assert.ok(calls.at(-1).startsWith('https://api-m.paypal.com/v1/billing/subscriptions/')); });
await t('client gives null for an unknown subscription', async () => { assert.equal(await v.subscription('I-NOSUCH01'), null); });
await t('sign-in is true and reuses the token', async () => { calls.length = 0; assert.equal(await v.signIn(), true); assert.equal(calls.length, 0); assert.equal(v.clientId, 'id'); });
await t('failed sign-in throws without the secret in the message', async () => {
  const bad = paypalVerifier({ PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'sec', PAYPAL_WEBHOOK_ID: 'W' }, async () => new Response('{}', { status: 401 }));
  await assert.rejects(bad.signIn(), (e) => !String(e.message).includes('sec') && /401/.test(e.message));
});

console.log(`checkout: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
