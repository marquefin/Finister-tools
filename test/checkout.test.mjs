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

// Credit packs: the runner makes the order at the database price and applies what PayPal says about the capture.
const packs = [{ price: '10', credits: 5000 }];
const orders = [], caps = { 'ORDER00001A': { order_id: 'ORDER00001A', order_status: 'COMPLETED', capture_id: 'CAP0000001', status: 'COMPLETED', amount: '10.00', currency: 'USD', custom_id: 'finpack:new', buyer: 'b@example.com' },
  'ORDERPEND01': { order_id: 'ORDERPEND01', order_status: 'COMPLETED', capture_id: 'CAP0000002', status: 'PENDING', amount: '10.00', currency: 'USD', custom_id: 'finpack:new', buyer: '' },
  'ORDERDECL01': { declined: 'INSTRUMENT_DECLINED' } };
const packCalls = [], applied = new Map();
const packClaim = async (capId, orderId, status, amount, currency, customId, buyer) => {
  packCalls.push({ capId, orderId, status, amount, currency, customId, buyer });
  if (status !== 'COMPLETED') return { state: 'pending' };
  if (applied.has(capId)) return { state: 'applied', key: null, label: 'cafe1234', credits: 5000 };
  applied.set(capId, true);
  return customId === 'finpack:new' ? { state: 'new', key: 'fin_' + 'p'.repeat(64), label: 'cafe1234', credits: '5000' } : { state: 'topped_up', key: null, label: customId.slice(8), credits: '5000' };
};
const pv = { ...verifier, createOrder: async (o) => { orders.push(o); return 'ORDER00001A'; }, captureOrder: async (id) => caps[id] || null };
const papp = createRunner(store, {}, (o) => logs.push(o), { paypal: { verifier: pv, apply: async () => 'ok' }, checkout: { html, plans: async () => plans, claim, packs: async () => packs, labelOk: async (l) => l === 'beef5678', packClaim } });
const ppost = (path, body, ip = '5.6.7.8') => papp.fetch(new Request('http://local' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) }));
await t('config lists the packs', async () => { const j = await (await get(papp, '/v1/checkout/config')).json(); assert.deepStrictEqual(j.packs, packs); });
await t('pack order uses the database price and asks for a new key', async () => {
  orders.length = 0;
  const j = await (await ppost('/v1/checkout/pack-order', { pack: '10', price: '0.01' })).json();
  assert.equal(j.order_id, 'ORDER00001A'); assert.deepStrictEqual(orders[0], { price: '10', credits: 5000, customId: 'finpack:new' });
});
await t('pack order for a top-up names that key', async () => { orders.length = 0; await ppost('/v1/checkout/pack-order', { pack: '10', label: 'BEEF5678' }); assert.equal(orders[0].customId, 'finpack:beef5678'); });
await t('pack order refuses an unknown pack, a bad label and an inactive key', async () => {
  orders.length = 0;
  assert.equal((await ppost('/v1/checkout/pack-order', { pack: '1' })).status, 400);
  assert.equal((await ppost('/v1/checkout/pack-order', { pack: '10', label: 'fin_beef' })).status, 400);
  assert.equal((await ppost('/v1/checkout/pack-order', { pack: '10', label: 'deadbeef' })).status, 400);
  assert.equal(orders.length, 0);
});
await t('pack claim takes the payment, hands over the key once and never logs it', async () => {
  logs.length = 0; packCalls.length = 0;
  const j = await (await ppost('/v1/checkout/pack-claim', { order_id: 'ORDER00001A' })).json();
  assert.equal(j.status, 'paid'); assert.match(j.key, /^fin_/); assert.equal(j.credits, 5000);
  assert.deepStrictEqual(packCalls[0], { capId: 'CAP0000001', orderId: 'ORDER00001A', status: 'COMPLETED', amount: '10.00', currency: 'USD', customId: 'finpack:new', buyer: 'b@example.com' });
  assert.equal(JSON.stringify(logs).includes('fin_'), false);
  const again = await (await ppost('/v1/checkout/pack-claim', { order_id: 'ORDER00001A' })).json();
  assert.equal(again.status, 'paid'); assert.equal(again.key, null); assert.equal(again.already, true);
});
await t('pending capture gives no key', async () => { const j = await (await ppost('/v1/checkout/pack-claim', { order_id: 'ORDERPEND01' })).json(); assert.equal(j.status, 'pending'); assert.equal(j.key, undefined); });
await t('declined payment is a 402 and nothing is applied', async () => { packCalls.length = 0; assert.equal((await ppost('/v1/checkout/pack-claim', { order_id: 'ORDERDECL01' })).status, 402); assert.equal(packCalls.length, 0); });
await t('unknown order is a 404, bad id a 400', async () => { assert.equal((await ppost('/v1/checkout/pack-claim', { order_id: 'NOSUCHORDER1' })).status, 404); assert.equal((await ppost('/v1/checkout/pack-claim', { order_id: 'x' })).status, 400); });
await t('pack routes are off without PayPal', async () => {
  const o = createRunner(store, {}, () => {}, { paypal: { settings: async () => null, apply: async () => 'ok' }, checkout: { html, plans: async () => plans, claim, packs: async () => packs, labelOk: async () => true, packClaim } });
  assert.equal((await o.fetch(new Request('http://local/v1/checkout/pack-order', { method: 'POST', body: '{"pack":"10"}' }))).status, 503);
});
// The PayPal client's order and capture, against a fake PayPal.
const ocalls = [];
const ofake = async (url, init = {}) => { ocalls.push({ url, init });
  if (url.endsWith('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 32400 }));
  if (url.endsWith('/v2/checkout/orders')) return new Response(JSON.stringify({ id: 'ORDER00001A', status: 'CREATED' }), { status: 201 });
  const done = { id: 'ORDER00001A', status: 'COMPLETED', payer: { email_address: 'b@example.com' }, purchase_units: [{ custom_id: 'finpack:new', payments: { captures: [{ id: 'CAP0000001', status: 'COMPLETED', amount: { currency_code: 'USD', value: '10.00' }, custom_id: 'finpack:new' }] } }] };
  if (url.endsWith('/ORDER00001A/capture')) return new Response(JSON.stringify(done), { status: 201 });
  if (url.endsWith('/ORDERTWICE1/capture')) return new Response(JSON.stringify({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] }), { status: 422 });
  if (url.endsWith('/ORDERTWICE1')) return new Response(JSON.stringify({ ...done, id: 'ORDERTWICE1' }));
  if (url.endsWith('/ORDERDECL01/capture')) return new Response(JSON.stringify({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'INSTRUMENT_DECLINED' }] }), { status: 422 });
  return new Response('{}', { status: 404 }); };
const ov = paypalVerifier({ PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'sec', PAYPAL_WEBHOOK_ID: 'W', PAYPAL_ENV: 'live' }, ofake);
await t('client makes a USD order with the pack price and no shipping', async () => {
  assert.equal(await ov.createOrder({ price: '10', credits: 5000, customId: 'finpack:new' }), 'ORDER00001A');
  const c = ocalls.find(x => x.url === 'https://api-m.paypal.com/v2/checkout/orders'); const b = JSON.parse(c.init.body);
  assert.equal(b.intent, 'CAPTURE'); assert.deepStrictEqual(b.purchase_units[0].amount, { currency_code: 'USD', value: '10.00' });
  assert.equal(b.purchase_units[0].custom_id, 'finpack:new'); assert.equal(b.application_context.shipping_preference, 'NO_SHIPPING');
  assert.ok(c.init.headers['PayPal-Request-Id']);
});
await t('client capture reads the capture', async () => {
  assert.deepStrictEqual(await ov.captureOrder('ORDER00001A'), { order_id: 'ORDER00001A', order_status: 'COMPLETED', capture_id: 'CAP0000001', status: 'COMPLETED', amount: '10.00', currency: 'USD', custom_id: 'finpack:new', buyer: 'b@example.com' });
  assert.equal(ocalls.at(-1).init.headers['PayPal-Request-Id'], 'finpack-capture-ORDER00001A');
});
await t('client capture of an already captured order reads the order', async () => { const r = await ov.captureOrder('ORDERTWICE1'); assert.equal(r.capture_id, 'CAP0000001'); assert.equal(r.order_id, 'ORDERTWICE1'); });
await t('client capture reports a decline and an unknown order', async () => { assert.deepStrictEqual(await ov.captureOrder('ORDERDECL01'), { declined: 'INSTRUMENT_DECLINED' }); assert.equal(await ov.captureOrder('NOSUCHORDER1'), null); });
await t('the page script parses', async () => { for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(m[1]); });

console.log(`checkout: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
