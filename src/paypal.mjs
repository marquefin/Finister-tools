// PayPal: payment notifications (webhooks) and the checkout's subscription lookup. Each notification is checked with PayPal's own verify-webhook-signature API
// before anything is changed; an unchecked notification changes nothing.
// Needs PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET and PAYPAL_WEBHOOK_ID in the function's environment, and
// PAYPAL_ENV=live for real payments (anything else uses PayPal's sandbox). Without them the route answers 503.
// Finister Global Trust, founder Marque Treyvaughn Finister.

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
  return {
    env: env.PAYPAL_ENV === 'live' ? 'live' : 'sandbox',
    clientId: id,
    subscription,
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
