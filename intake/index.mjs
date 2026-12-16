// Finister Global Trust business needs intake (the `intake` Neon function).
// Takes requests from the public "Tell us what your business needs" page and saves them in this branch's
// business_need_request table (sql/008_business_needs.sql). It holds no keys: the database connection comes from
// the function's own DATABASE_URL. It only inserts rows; it never reads a request back to the caller.
// Spam guards: allowed page origins only, a hidden honeypot field, a minimum fill time, size limits on every
// field, at most 5 requests a day per visitor (counted by a one-day hash of the address, never the address
// itself) and at most 300 a day in all.
// Finister Global Trust.

const SELF = 'https://br-sweet-glade-bdk1d7x0-intake.compute.c-8.us-east-2.aws.neon.tech';
// INTAKE_SERVE_FORM=1 (config) also serves the form itself at /form on this address, for testing before the
// GitHub Pages copy is live. Off by default.
const SERVE_FORM = String(process.env.INTAKE_SERVE_FORM || '') === '1';
const ORIGINS = String(process.env.INTAKE_ORIGINS || 'https://marquefin.github.io')
  .split(',').map((s) => s.trim()).filter(Boolean).concat(SERVE_FORM ? [SELF] : []);
const PER_VISITOR_DAY = 5;
const ALL_DAY = 300;
const MIN_FILL_MS = 4000;
const MAX_FILL_MS = 2 * 24 * 3600 * 1000;
const NEEDS = ['website', 'online_booking', 'online_ordering', 'google_listing', 'phone_text', 'walk_in', 'payments', 'reviews', 'checkup', 'other'];
const URGENCY = ['this_week', 'this_month', 'next_3_months', 'just_exploring'];
const PREFS = ['phone', 'text', 'email', 'either'];
export const CONSENT_TEXT = 'I agree that Finister Global Trust may save what I entered here and contact me about this request by the phone or email I gave. It is not sold or shared, and I can ask for it to be deleted at any time.';

export async function sql(query, params = [], fetchImpl = fetch) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const host = new URL(url).hostname.replace(/^[^.]+\./, 'api.');
  const r = await fetchImpl(`https://${host}/sql`, {
    method: 'POST',
    headers: { 'Neon-Connection-String': url, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, params }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error('database answered ' + r.status);
  return (await r.json()).rows;
}

const clean = (v, max) => {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\s+\n/g, '\n').trim();
  return s ? s.slice(0, max) : null;
};
const oneLine = (v, max) => { const s = clean(v, max); return s ? s.replace(/\s+/g, ' ') : null; };

export function validate(body, now = Date.now()) {
  const errors = [];
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { errors: ['form'], spam: false };
  if (clean(body.company_site, 200)) return { errors: [], spam: true };           // honeypot: people never see it
  const started = Number(body.started_at);
  if (!Number.isFinite(started) || now - started < MIN_FILL_MS || now - started > MAX_FILL_MS) return { errors: [], spam: true };

  const r = {
    business_name: oneLine(body.business_name, 120),
    contact_name: oneLine(body.contact_name, 80),
    phone: oneLine(body.phone, 30),
    email: oneLine(body.email, 160),
    contact_pref: PREFS.includes(body.contact_pref) ? body.contact_pref : 'either',
    city: oneLine(body.city, 80),
    state: oneLine(body.state, 40),
    business_type: oneLine(body.business_type, 80),
    website: oneLine(body.website, 200),
    needs: Array.isArray(body.needs) ? [...new Set(body.needs.filter((n) => NEEDS.includes(n)))] : [],
    other_need: clean(body.other_need, 300),
    urgency: URGENCY.includes(body.urgency) ? body.urgency : null,
    notes: clean(body.notes, 2000),
  };
  if (!r.business_name) errors.push('business_name');
  if (!r.contact_name) errors.push('contact_name');
  if (r.phone && !/^[0-9+().\-\s x]{7,30}$/i.test(r.phone)) errors.push('phone');
  if (r.phone && (r.phone.match(/\d/g) || []).length < 7) errors.push('phone');
  if (r.email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(r.email)) errors.push('email');
  if (!r.phone && !r.email) errors.push('phone_or_email');
  if (!r.city) errors.push('city');
  if (!r.state || r.state.length < 2) errors.push('state');
  if (!r.business_type) errors.push('business_type');
  if (r.website && !/^(https?:\/\/)?[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(\/\S*)?$/i.test(r.website)) errors.push('website');
  if (!r.needs.length) errors.push('needs');
  if (r.needs.includes('other') && !r.other_need) errors.push('other_need');
  if (!r.urgency) errors.push('urgency');
  if (body.consent !== true) errors.push('consent');
  return { errors: [...new Set(errors)], spam: false, row: r };
}

async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
const newRef = () => 'FGT-' + Array.from(crypto.getRandomValues(new Uint8Array(4))).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();

function cors(origin) {
  const h = { 'Vary': 'Origin', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (origin && ORIGINS.includes(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Content-Type';
    h['Access-Control-Max-Age'] = '600';
  }
  return h;
}
const json = (status, obj, origin) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', ...cors(origin) } });
const log = (o) => console.log(JSON.stringify({ at: new Date().toISOString(), ...o }));

export async function handle(request, deps = {}) {
  const run = deps.sql || sql;
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
  if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/v1/health')) {
    return json(200, { ok: true, service: 'Finister Global Trust business needs intake' }, origin);
  }
  if (SERVE_FORM && request.method === 'GET' && url.pathname === '/form') {
    const { readFileSync } = await import('node:fs');
    const html = readFileSync(new URL('./form.html', import.meta.url), 'utf8').replace(SELF + '/v1/business-needs', '/v1/business-needs');
    return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
      'X-Robots-Tag': 'noindex' } });
  }
  if (url.pathname !== '/v1/business-needs') return json(404, { ok: false, error: 'not_found' }, origin);
  if (request.method !== 'POST') return json(405, { ok: false, error: 'method' }, origin);
  if (!origin || !ORIGINS.includes(origin)) { log({ event: 'refused', why: 'origin' }); return json(403, { ok: false, error: 'origin' }, origin); }

  const text = await request.text();
  if (text.length > 12000) return json(413, { ok: false, error: 'too_large' }, origin);
  let body; try { body = JSON.parse(text); } catch { return json(400, { ok: false, error: 'form', fields: ['form'] }, origin); }

  const v = validate(body);
  if (v.spam) { log({ event: 'dropped', why: 'spam_guard' }); return json(200, { ok: true, ref: newRef() }, origin); }
  if (v.errors.length) return json(422, { ok: false, error: 'fields', fields: v.errors }, origin);

  const ip = (request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || '').split(',')[0].trim();
  const day = new Date().toISOString().slice(0, 10);
  const ipDay = ip ? await sha256('finister-intake|' + day + '|' + ip) : null;
  try {
    const [c] = await run(`select count(*) filter (where ip_day_hash = $1)::int mine, count(*)::int total
      from business_need_request where received_at > now() - interval '24 hours'`, [ipDay]);
    if ((ipDay && c.mine >= PER_VISITOR_DAY) || c.total >= ALL_DAY) { log({ event: 'refused', why: 'rate' }); return json(429, { ok: false, error: 'rate' }, origin); }
    const r = v.row;
    const ref = newRef();
    await run(`insert into business_need_request (ref, business_name, contact_name, phone, email, contact_pref, city, state,
        business_type, website, needs, other_need, urgency, notes, consent, consent_text, ip_day_hash)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,array(select jsonb_array_elements_text($11::jsonb)),$12,$13,$14,true,$15,$16)`,
      [ref, r.business_name, r.contact_name, r.phone, r.email, r.contact_pref, r.city, r.state, r.business_type,
        r.website, JSON.stringify(r.needs), r.other_need, r.urgency, r.notes, CONSENT_TEXT, ipDay]);
    log({ event: 'saved', ref });
    return json(200, { ok: true, ref }, origin);
  } catch (e) {
    log({ event: 'error', message: String(e && e.message).slice(0, 160) });
    return json(503, { ok: false, error: 'unavailable' }, origin);
  }
}

export default { fetch: (request) => handle(request) };
