// PayPal: payment notifications (webhooks) and the checkout's subscription lookup. Each notification is checked with PayPal's own verify-webhook-signature API
// before anything is changed; an unchecked notification changes nothing.
// Needs PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET and PAYPAL_WEBHOOK_ID in the function's environment, and
// PAYPAL_ENV=live for real payments (anything else uses PayPal's sandbox). Without them the route answers 503.
// Finister Global Trust, founder Marque Treyvaughn Finister.

import { randomUUID } from 'node:crypto';

export const PAYPAL_MAX_BYTES = 256 * 1024;
const HEADERS = ['paypal-auth-algo', 'paypal-cert-url', 'paypal-transmission-id', 'paypal-transmission-sig', 'paypal-transmission-time'];

export function paypalVerifier(env, fetchImpl = fetch) {
  const id = env.PAYPAL_CLIENT_ID, secret = env.PAYPAL_CLIENT_SECRET, webhookId = env.PAYPAL_WEBHOOK_ID;
  if (!id || !secret || !webhookId) return null;
  const api = env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
  let token = null, tokenUntil = 0;
  async function accessToken() {
    if (token && Date.now() < tokenUntil) return token;
    const r = await fetchImpl(api + '/v1/oauth2/token', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    if (!r.ok) throw new Error('paypal token answered ' + r.status);
    const j = await r.json();
    token = j.access_token;
    tokenUntil = Date.now() + Math.max(60, (Number(j.expires_in) || 300) - 120) * 1000;
    return token;
  }
  // Reads one subscription from PayPal: its status, plan and subscriber email. null when PayPal has no such id.
  async function subscription(id) {
    const r = await fetchImpl(api + '/v1/billing/subscriptions/' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + await accessToken(), Accept: 'application/json' } });
    if (r.status === 401) token = null;
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('paypal subscription answered ' + r.status);
    const j = await r.json();
    return { status: String(j.status || ''), plan_id: String(j.plan_id || ''), buyer: String((j.subscriber && j.subscriber.email_address) || '').slice(0, 200) };
  }
  // Credit packs: the runner makes the order (price from the database, never the browser) and takes the payment.
  // custom_id says which key to top up ('finpack:<label>') or that a new key is wanted ('finpack:new').
  async function createOrder({ price, credits, customId }) {
    const r = await fetchImpl(api + '/v2/checkout/orders', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json', Accept: 'application/json', 'PayPal-Request-Id': 'finpack-' + randomUUID() },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [{ amount: { currency_code: 'USD', value: Number(price).toFixed(2) }, custom_id: customId, description: 'Finister runner credit pack: ' + credits + ' credits' }],
        application_context: { brand_name: 'Finister Global Trust', shipping_preference: 'NO_SHIPPING', user_action: 'PAY_NOW' },
      }),
    });
    if (r.status === 401) token = null;
    if (!r.ok) throw new Error('paypal order answered ' + r.status);
    const j = await r.json();
    if (typeof j.id !== 'string') throw new Error('paypal order gave no id');
    return j.id;
  }
  // Takes the payment for an order the buyer approved. Asking again for the same order is safe: PayPal answers
  // the same capture. null when PayPal has no such order; { declined } when the buyer's payment was refused.
  async function captureOrder(orderId) {
    const path = api + '/v2/checkout/orders/' + encodeURIComponent(orderId);
    let r = await fetchImpl(path + '/capture', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json', Accept: 'application/json', 'PayPal-Request-Id': 'finpack-capture-' + orderId },
      body: '{}',
    });
    if (r.status === 401) token = null;
    if (r.status === 404) return null;
    if (r.status === 422) {
      const e = await r.json().catch(() => ({}));
      const issue = String(((e.details || [])[0] || {}).issue || e.name || '');
      if (issue !== 'ORDER_ALREADY_CAPTURED') return { declined: issue.slice(0, 60) || 'UNPROCESSABLE' };
      r = await fetchImpl(path, { headers: { Authorization: 'Bearer ' + await accessToken(), Accept: 'application/json' } });
      if (r.status === 404) return null;
    }
    if (!r.ok) throw new Error('paypal capture answered ' + r.status);
    const j = await r.json();
    const unit = (j.purchase_units || [])[0] || {};
    const cap = ((unit.payments || {}).captures || [])[0] || {};
    return {
      order_id: String(j.id || orderId), order_status: String(j.status || ''),
      capture_id: String(cap.id || ''), status: String(cap.status || ''),
      amount: String((cap.amount || {}).value || ''), currency: String((cap.amount || {}).currency_code || ''),
      custom_id: String(cap.custom_id || unit.custom_id || ''),
      buyer: String((j.payer && j.payer.email_address) || '').slice(0, 200),
    };
  }
  return {
    env: env.PAYPAL_ENV === 'live' ? 'live' : 'sandbox',
    clientId: id,
    subscription,
    createOrder,
    captureOrder,
    // Signs in to PayPal with the saved app settings. true when PayPal gives a token; the token is never returned.
    async signIn() { await accessToken(); return true; },
    // headers: a function name -> value. rawBody: the notification exactly as received.
    async verify(header, rawBody) {
      const h = {};
      for (const name of HEADERS) { const v = header(name); if (!v) return false; h[name] = v; }
      // PayPal signs the event as sent, so it goes back verbatim rather than re-serialized.
      const body = '{' + [
        ['auth_algo', h['paypal-auth-algo']], ['cert_url', h['paypal-cert-url']], ['transmission_id', h['paypal-transmission-id']],
        ['transmission_sig', h['paypal-transmission-sig']], ['transmission_time', h['paypal-transmission-time']], ['webhook_id', webhookId],
      ].map(([k, v]) => JSON.stringify(k) + ':' + JSON.stringify(v)).join(',') + ',"webhook_event":' + rawBody + '}';
      const r = await fetchImpl(api + '/v1/notifications/verify-webhook-signature', {
        method: 'POST', headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json' }, body,
      });
      if (r.status === 401) token = null;
      if (!r.ok) throw new Error('paypal verify answered ' + r.status);
      return (await r.json()).verification_status === 'SUCCESS';
    },
  };
}
