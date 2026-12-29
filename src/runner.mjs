// Finister tool runner: list, describe and run Finister tools over HTTP, plus an MCP door at /mcp.
// Finister Global Trust, founder Marque Treyvaughn Finister.
import { Hono } from 'hono';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { canon } from './canon.mjs';
import { PAYPAL_MAX_BYTES, paypalVerifier } from './paypal.mjs';
import { runRound } from './team.mjs';

export const LIMITS = {
  runMs: 2000,               // time allowed per run
  requestBytes: 1_000_000,   // 1 MB per request
  fileRequestBytes: 5_000_000, // 5 MB for tools that take file bytes
  answerBytes: 1_000_000,    // 1 MB per answer
  perMinute: 60,             // runs per key per minute (per running copy)
  perDay: 5000,              // runs per key per day (per running copy)
};
// Tools whose input carries file bytes (base64) get the larger request size.
const takesFiles = (t) => !!t && JSON.stringify(t.meta.inputSchema || {}).includes('base64');

const sha256 = (s) => createHash('sha256').update(String(s)).digest();

// Keys: RUNNER_KEY holds one or more keys (comma separated); RUNNER_KEY_SHA256 holds hex SHA-256
// hashes of keys. Either may be empty. With neither set, nothing but /v1/health answers.
// The database adds key hashes too (runner_key), so a new key needs no redeploy.
function keyChecker(env) {
  const fixed = [];
  for (const k of String(env.RUNNER_KEY || '').split(',').map(s => s.trim()).filter(Boolean)) fixed.push(sha256(k));
  for (const h of String(env.RUNNER_KEY_SHA256 || '').split(',').map(s => s.trim().toLowerCase()).filter(s => /^[0-9a-f]{64}$/.test(s))) fixed.push(Buffer.from(h, 'hex'));
  const all = (extra) => fixed.concat((extra || []).filter(h => /^[0-9a-f]{64}$/.test(h)).map(h => Buffer.from(h, 'hex')));
  return {
    configured: (extra) => all(extra).length > 0,
    // Hex SHA-256 of the key in an "Authorization: Bearer <key>" header, or null. Used to look up buyer keys.
    hashOf(header) {
      const m = /^Bearer\s+(.+)$/i.exec(header || '');
      const k = m && m[1].trim();
      return k && k.length <= 200 ? sha256(k).toString('hex') : null;
    },
    // Returns a short, non-secret label for the key (first 8 hex of its hash), or null.
    check(header, extra) {
      const m = /^Bearer\s+(.+)$/i.exec(header || '');
      if (!m) return null;
      const got = sha256(m[1].trim());
      for (const h of all(extra)) if (timingSafeEqual(got, h)) return got.toString('hex').slice(0, 8);
      return null;
    },
  };
}

// In-memory rate limits. Each running copy keeps its own counts; a shared store comes later.
function rateLimiter() {
  const minute = new Map(), day = new Map();
  return (label) => {
    const now = Date.now(), m = Math.floor(now / 60000), d = Math.floor(now / 86400000);
    const mk = label + ':' + m, dk = label + ':' + d;
    const mc = (minute.get(mk) || 0) + 1, dc = (day.get(dk) || 0) + 1;
    if (minute.size > 10000) minute.clear();
    if (day.size > 10000) day.clear();
    minute.set(mk, mc); day.set(dk, dc);
    if (mc > LIMITS.perMinute) return 'E_RATE_MINUTE';
    if (dc > LIMITS.perDay) return 'E_RATE_DAY';
    return null;
  };
}

const testOf = (t) => (t.test ? t.test.status : 'untested');
function summary(t) {
  return { id: t.meta.id, name: t.meta.name, version: t.meta.version, set: t.meta.set, setName: t.meta.setName, description: t.meta.description, async: !!t.meta.async, runnable: t.runnable, tested: testOf(t), ...(t.meta.runsAs ? { copyOf: t.meta.runsAs } : {}) };
}
function detail(t) {
  const m = t.meta;
  return { id: m.id, name: m.name, version: m.version, set: m.set, setName: m.setName, description: m.description, specs: m.specs, async: !!m.async, runnable: t.runnable, tested: testOf(t), ...(m.runsAs ? { copyOf: m.runsAs } : {}), inputSchema: m.inputSchema, outputSchema: m.outputSchema, example: m.example, page: m.page, credit: m.credit };
}
function search(tools, q, set, limit) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const t of tools.values()) {
    if (set != null && set !== '' && String(t.meta.set) !== String(set)) continue;
    const hay = [t.meta.id, t.meta.name, t.meta.description, (t.meta.specs || []).join(' '), t.meta.setName].join(' ').toLowerCase();
    let score = 0;
    for (const w of words) { if (!hay.includes(w)) { score = -1; break; } score += t.meta.name.toLowerCase().includes(w) ? 3 : 1; }
    if (score >= 0) out.push([score, t]);
  }
  out.sort((a, b) => b[0] - a[0] || a[1].meta.id.localeCompare(b[1].meta.id));
  return out.slice(0, limit || out.length).map(x => summary(x[1]));
}

function err(code, message, extra) { return Object.assign({ ok: false, errors: [{ code, message }] }, extra || {}); }

// store: see store.mjs. testKey(): reads a runner key for the keyed end-to-end check (optional).
// buyers (optional): { status(hash), charge(hash, credits), refund(hash, charge) } for per-buyer keys. Owner keys
// (RUNNER_KEY, RUNNER_KEY_SHA256, runner_key) stay unmetered; every buyer run is charged before it runs.
export const RUN_CREDITS = 1; // credits one tool run costs a buyer
export function createRunner(store, env = {}, log = (o) => console.log(JSON.stringify(o)), opts = {}) {
  const keys = keyChecker(env);
  const limit = rateLimiter();
  const buyers = opts.buyers || null;
  // Buyer key lookups are cached for 10 s (hits and misses) so listing and searching don't query the database on
  // every call. Runs are always charged in the database, so a revoked key is refused on its next run at once.
  const buyerCache = new Map();
  async function buyerStatus(hash) {
    const hit = buyerCache.get(hash);
    if (hit && Date.now() - hit.at < 10000) return hit.v;
    const v = await buyers.status(hash);
    if (buyerCache.size > 5000) buyerCache.clear();
    buyerCache.set(hash, { at: Date.now(), v });
    return v;
  }
  const keyRefused = (code) => code === 'E_KEY_REVOKED' ? [403, err('E_KEY_REVOKED', 'This key has been turned off.')]
    : code === 'E_KEY_EXPIRED' ? [403, err('E_KEY_EXPIRED', 'This key has expired.')]
    : [401, err('E_UNAUTHORIZED', 'Send your runner key as "Authorization: Bearer <key>".')];
  let tools = new Map();
  const current = async () => { const s = await store.ready(); tools = s.tools; return s; };

  // Runs one tool. Never logs the input or the answer, only sizes, time and the error code.
  async function runTool(id, input, who, via) {
    const keyLabel = who.label;
    const started = Date.now();
    const t = tools.get(id);
    const finish = (status, body) => {
      const ms = Date.now() - started;
      const text = JSON.stringify(body);
      log({ at: new Date(started).toISOString(), via, tool: id, key: keyLabel, status, ms, outBytes: Buffer.byteLength(text), error: body.ok ? null : body.errors?.[0]?.code });
      return { status, body, ms };
    };
    if (!t) return finish(404, err('E_NOT_FOUND', 'No tool with that id.'));
    if (!t.runnable) return finish(409, err('E_NOT_RUNNABLE', 'This tool is listed but its code is not in the runner yet.'));
    const rate = limit(keyLabel);
    if (rate) return finish(429, err(rate, rate === 'E_RATE_MINUTE' ? `More than ${LIMITS.perMinute} runs this minute.` : `More than ${LIMITS.perDay} runs today.`));
    if (input === null || typeof input !== 'object' || Array.isArray(input)) return finish(400, err('E_INPUT', 'Input must be a JSON object.'));
    const v = store.validators(t);
    if (!v.input(input)) return finish(400, err('E_SCHEMA', 'Input does not match the tool\'s input schema.', { details: v.input.errors.slice(0, 10).map(e => ({ path: e.instancePath || '/', message: e.message })) }));
    // A buyer key pays for the run before it starts; a run the runner itself fails is given back.
    let charge = null;
    if (who.buyer) {
      try { charge = await buyers.charge(who.buyer, RUN_CREDITS); }
      catch (e) { log({ at: new Date().toISOString(), event: 'charge', key: keyLabel, error: String(e && e.message).slice(0, 200) }); return finish(503, err('E_KEYS_UNAVAILABLE', 'Your key could not be checked just now. Try again shortly.')); }
      if (!charge || !charge.ok) {
        buyerCache.delete(who.buyer);
        if (charge && charge.code === 'E_NO_CREDITS') return finish(402, err('E_NO_CREDITS', 'This key has no credits left.', { usage: { monthlyLeft: charge.monthlyLeft, balance: charge.balance, renews: charge.renews } }));
        const [status, body] = keyRefused(charge && charge.code);
        return finish(status, body);
      }
    }
    const giveBack = async () => {
      if (!charge) return;
      try { await buyers.refund(who.buyer, charge); }
      catch (e) { log({ at: new Date().toISOString(), event: 'refund', key: keyLabel, error: String(e && e.message).slice(0, 200) }); }
    };
    const usage = charge ? { usage: { monthlyLeft: charge.monthlyLeft, balance: charge.balance } } : {};
    const r = await store.exec(t, input, LIMITS.runMs);
    if (r.error === 'E_TIMEOUT') { await giveBack(); return finish(504, err('E_TIMEOUT', 'The tool took longer than ' + LIMITS.runMs + ' ms.')); }
    if (r.error) { await giveBack(); return finish(500, err('E_RUNTIME', 'The tool failed unexpectedly.')); }
    const result = r.result;
    if (Buffer.byteLength(JSON.stringify(result)) > LIMITS.answerBytes) { await giveBack(); return finish(413, err('E_ANSWER_TOO_LARGE', 'The answer is over 1 MB.')); }
    if (result && result.ok === false) return finish(422, { ok: false, tool: id, version: t.meta.version, errors: result.errors, credit: t.meta.credit, ...usage });
    if (!v.output(result)) { await giveBack(); return finish(500, err('E_OUTPUT_SCHEMA', 'The tool\'s answer did not match its output schema.')); }
    const ms = Date.now() - started;
    return finish(200, { ok: true, tool: id, version: t.meta.version, result, ms, credit: t.meta.credit, ...usage });
  }

  async function guard(c) {
    let s;
    try { s = await current(); } catch (e) { log({ at: new Date().toISOString(), event: 'load', error: String(e && e.message).slice(0, 200) }); return { res: c.json(err('E_STARTING', 'The runner could not load its tools. Try again shortly.'), 503) }; }
    if (!keys.configured(s.keys) && !buyers) return { res: c.json(err('E_NO_KEY_SET', 'No runner key is set on this deployment.'), 503) };
    const header = c.req.header('authorization');
    const label = keys.check(header, s.keys);
    if (label) return { label };
    const hash = buyers ? keys.hashOf(header) : null;
    if (hash) {
      let st;
      try { st = await buyerStatus(hash); }
      catch (e) { log({ at: new Date().toISOString(), event: 'key-lookup', error: String(e && e.message).slice(0, 200) }); return { res: c.json(err('E_KEYS_UNAVAILABLE', 'Your key could not be checked just now. Try again shortly.'), 503) }; }
      if (st && st.ok) return { label: hash.slice(0, 8), buyer: hash };
      const [status, body] = keyRefused(st && st.code);
      return { res: c.json(body, status) };
    }
    return { res: c.json(err('E_UNAUTHORIZED', 'Send your runner key as "Authorization: Bearer <key>".'), 401) };
  }

  async function readJson(c, maxBytes) {
    const len = Number(c.req.header('content-length') || 0);
    if (len > maxBytes) return { error: [413, err('E_TOO_LARGE', `Request is over ${maxBytes} bytes.`)] };
    const buf = await c.req.arrayBuffer();
    if (buf.byteLength > maxBytes) return { error: [413, err('E_TOO_LARGE', `Request is over ${maxBytes} bytes.`)] };
    try { return { value: JSON.parse(new TextDecoder().decode(buf) || '{}') }; } catch { return { error: [400, err('E_JSON', 'The body is not valid JSON.')] }; }
  }

  const app = new Hono();
  app.onError((e, c) => { log({ at: new Date().toISOString(), via: 'http', status: 500, error: 'E_SERVER' }); return c.json(err('E_SERVER', 'Something went wrong in the runner.'), 500); });
  app.notFound((c) => c.json(err('E_NOT_FOUND', 'No such route.'), 404));

  app.get('/', (c) => c.json({ ok: true, name: 'Finister tool runner', routes: ['GET /v1/health', 'GET /v1/selftest', 'GET /v1/selftest/keyed', 'GET /v1/usage', 'GET /v1/tools?q=&set=', 'GET /v1/tools/{id}', 'POST /v1/tools/{id}/run', 'POST /mcp', 'POST /v1/paypal/webhook', 'GET /checkout', 'GET /v1/checkout/config', 'POST /v1/checkout/claim', 'POST /v1/checkout/pack-order', 'POST /v1/checkout/pack-claim', 'GET /v1/team', 'POST /v1/team/run'] }));
  app.get('/v1/health', async (c) => {
    try { const s = await current(); return c.json({ ok: true, tools: s.tools.size, runnable: [...s.tools.values()].filter(t => t.runnable).length, passed: s.tests.passed, keySet: keys.configured(s.keys), build: env.RUNNER_BUILD || null }); }
    catch { return c.json({ ok: false, tools: 0, build: env.RUNNER_BUILD || null }, 503); }
  });

  // Self-test: every tool's example is run when the tools load and again whenever the table or the page pins
  // change. Open without a key; it shows counts and failing ids, never inputs or answers.
  app.get('/v1/selftest', async (c) => {
    const s = await current();
    const ids = [...s.tools.values()];
    return c.json({ ok: s.tests.failed === 0, tools: s.tools.size, runnable: ids.filter(t => t.runnable).length, copies: ids.filter(t => t.meta.runsAs).length,
      passed: s.tests.passed, failed: s.tests.failed, untested: s.tests.untested, failing: s.tests.failing,
      notRunnable: ids.filter(t => !t.runnable).map(t => t.meta.id), pages: s.pages, testedAt: s.testedAt, node: process.version });
  });

  // Keyed end-to-end check: calls this runner the way an AI client would, with a key the runner reads from its
  // database. The key is never shown; the answer is only each step's status. `via` sends each call: the public
  // address by default (GET /v1/selftest/keyed), or this same instance on the scheduled tick (inProcess), because
  // a call over the public address can start a fresh instance, and every fresh instance reads the whole tool list
  // from the database again (about 7 MB each time). The checkout page is always fetched over the public address,
  // so the tick still shows the runner can be reached; serving that page reads nothing from the database.
  let keyed = null, keyedAt = 0;
  const publicOrigin = (c) => (env.RUNNER_PUBLIC_URL ? new URL(env.RUNNER_PUBLIC_URL).origin : new URL(c.req.url).origin);
  const inProcess = (url, init) => app.fetch(new Request(url, init));
  function keyedCheck(origin, via = fetch) {
    if (keyed && Date.now() - keyedAt < 60000) return keyed;
    keyedAt = Date.now();
    keyed = (async () => {
      const s = await current();
      const key = await opts.testKey();
      if (!key) return { ok: false, error: 'E_NO_KEY' };
      const pick = [...s.tools.values()].find(t => t.runnable && t.test && t.test.status === 'passed');
      const steps = [];
      const call = async (name, path, body, auth = true, useKey = key) => {
        const t0 = Date.now();
        try {
          const r = await via(origin + path, { method: body === undefined ? 'GET' : 'POST', headers: Object.assign({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, auth ? { Authorization: 'Bearer ' + useKey } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
          const j = await r.json().catch(() => null);
          steps.push({ step: name, status: r.status, ms: Date.now() - t0 });
          return j;
        } catch (e) { steps.push({ step: name, status: 0, error: 'E_FETCH' }); return null; }
      };
      const noKey = await call('no key is refused', '/v1/tools', undefined, false);
      const init = await call('mcp initialize', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'finister-selftest', version: '1' } } });
      const list = await call('mcp tools/list', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const found = await call('mcp search_tools', '/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_tools', arguments: { query: pick.meta.name.split(/\s+/)[0], limit: 50 } } });
      const desc = await call('mcp describe_tool', '/mcp', { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'describe_tool', arguments: { id: pick.meta.id } } });
      const ran = await call('mcp run_tool', '/mcp', { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'run_tool', arguments: { id: pick.meta.id, input: pick.meta.example.input } } });
      const http = await call('http run', '/v1/tools/' + encodeURIComponent(pick.meta.id) + '/run', pick.meta.example.input);
      // A made-up buyer key: refused with 401 shows the buyer key lookup reaches the database (a 503 would not).
      const stranger = buyers ? await call('unknown buyer key is refused', '/v1/tools', undefined, true, 'fin_' + randomBytes(32).toString('hex')) : null;
      // An unsigned PayPal notification: 503 while PayPal isn't set up, 400 once it is. Either way nothing changes.
      const paypalOn = !!(await paypalV());
      const unsigned = opts.paypal ? await call('unsigned PayPal notification is refused', '/v1/paypal/webhook', { id: 'WH-SELFTEST', event_type: 'SELFTEST' }, false) : null;
      // PayPal sign-in with the saved app settings (a token, reused for hours, never shown), and the checkout.
      let signedIn = null;
      if (paypalOn) { const t0 = Date.now(); try { signedIn = await (await paypalV()).signIn(); steps.push({ step: 'PayPal sign-in', status: 200, ms: Date.now() - t0 }); } catch (e) { signedIn = false; steps.push({ step: 'PayPal sign-in', status: 0, error: String(e && e.message).replace(/[^\w ]/g, '').slice(0, 60) }); } }
      let coPage = null, coCfg = null;
      if (opts.checkout) {
        const t0 = Date.now();
        try { const r = await fetch(origin + '/checkout'); coPage = r.status === 200 && /Runner checkout/.test(await r.text()); steps.push({ step: 'checkout page', status: r.status, ms: Date.now() - t0 }); }
        catch { coPage = false; steps.push({ step: 'checkout page', status: 0, error: 'E_FETCH' }); }
        coCfg = await call('checkout plans', '/v1/checkout/config', undefined, false);
      }
      const same = (x) => !!x && canon(x.result) === canon(pick.meta.example.output);
      const checks = {
        noKeyRefused: steps[0].status === 401 && !!noKey && noKey.ok === false,
        initialized: !!init && !!init.result && !!init.result.serverInfo,
        listsThreeTools: !!list && !!list.result && list.result.tools.map(t => t.name).join(',') === 'search_tools,describe_tool,run_tool',
        searchFindsTool: !!found && !!found.result && found.result.structuredContent.tools.some(t => t.id === pick.meta.id),
        describeHasSchema: !!desc && !!desc.result && !!desc.result.structuredContent.tool.inputSchema,
        mcpRunMatchesExample: !!ran && !!ran.result && same(ran.result.structuredContent),
        httpRunMatchesExample: same(http),
        ...(buyers ? { unknownBuyerKeyRefused: steps.find(x => x.step === 'unknown buyer key is refused').status === 401 && !!stranger && stranger.ok === false } : {}),
        ...(opts.paypal ? { paypalUnsignedRefused: steps.find(x => x.step === 'unsigned PayPal notification is refused').status === (paypalOn ? 400 : 503) && !!unsigned && unsigned.ok === false } : {}),
        ...(paypalOn ? { paypalSignIn: signedIn === true } : {}),
        ...(opts.checkout ? { checkoutPage: coPage === true, checkoutPlans: !!coCfg && coCfg.ok === true && (paypalOn ? !!coCfg.client_id && coCfg.plans.length > 0 : coCfg.plans.length === 0),
          ...(opts.checkout.packs && paypalOn ? { checkoutPacks: !!coCfg && Array.isArray(coCfg.packs) && coCfg.packs.length > 0 } : {}) } : {}),
      };
      return { ok: Object.values(checks).every(Boolean), tool: pick.meta.id, checks, steps, ...(opts.paypal ? { paypal: paypalOn ? 'on' : 'off' } : {}), at: new Date().toISOString() };
    })().catch(() => ({ ok: false, error: 'E_SELFTEST' }));
    return keyed;
  }
  app.get('/v1/selftest/keyed', async (c) => {
    if (!opts.testKey) return c.json(err('E_UNAVAILABLE', 'No key source for this check.'), 503);
    return c.json(await keyedCheck(publicOrigin(c)));
  });

  // Runner team (src/team.mjs): one round at a time; the result is saved through opts.team.record.
  let teamRound = null;
  function teamRun(trigger) {
    if (teamRound) return teamRound;
    teamRound = (async () => {
      let last = null;
      try { const l = await opts.team.last(); if (l) last = { failing: l.failing || [], ms: new Map(Object.entries(l.ms || {})) }; } catch { /* first round, or the database is busy */ }
      const r = await runRound(store, { limitMs: LIMITS.runMs, last });
      tools = (await store.ready()).tools;
      const results = r.lanes.flatMap(l => l.results.map(x => ({ ...x, runner: l.runner })));
      let round = null;
      try { round = await opts.team.record({ startedAt: r.startedAt, trigger, lead: r.plan, supervisor: r.supervisor, manager: r.manager, results }); }
      catch (e) { log({ at: new Date().toISOString(), event: 'team-record', error: String(e && e.message).slice(0, 200) }); }
      log({ at: new Date().toISOString(), event: 'team', trigger, round, ok: r.manager.ok, passed: r.manager.passed, failed: r.manager.failed, ms: r.manager.ms });
      return { round, ...r.manager, runners: r.supervisor.perRunner, problems: r.supervisor.problems };
    })().finally(() => { teamRound = null; });
    return teamRound;
  }

  // Scheduled tick (a Neon trigger calls it every hour): picks up new rows and page pins, reruns the examples
  // when anything changed, runs the keyed end-to-end check, and records both in runner_checks.
  // Quiet tick: a fresh instance would have to read the whole tool list (about 7 MB) just to find nothing new.
  // So when this instance has no tool list yet, the tool list and pins are unchanged since the last full tick,
  // that tick passed, and it was less than RUNNER_FULL_TICK_HOURS ago (6 by default), the tick only records that
  // nothing changed. Any change, any failure, or the time running out brings back a full tick.
  const fullTickMs = () => (Number(env.RUNNER_FULL_TICK_HOURS) > 0 ? Number(env.RUNNER_FULL_TICK_HOURS) : 6) * 3600000;
  app.all('/v1/tick', async (c) => {
    let pins = null;
    if (opts.autoPin) { try { pins = await opts.autoPin(); } catch (e) { pins = { error: String(e && e.message).slice(0, 200) }; } }
    // Tools of newly pinned pages that aren't in the tool list yet. New rows change the signature, so this tick is a full one.
    if (opts.autoList && pins && !pins.error && !pins.stale) {
      try { const l = await opts.autoList(); if (l.added || l.skipped.length) pins = { ...pins, listed_tools: l.added, ...(l.skipped.length ? { not_listed: l.skipped } : {}) }; }
      catch (e) { pins = { ...pins, list_error: String(e && e.message).slice(0, 200) }; }
    }
    let sig = null;
    if (opts.signature && opts.lastTick && !(store.state && store.state.testedAt) && !(pins && pins.pinned)) {
      let prev = null;
      try { sig = (await opts.signature()).data; prev = await opts.lastTick(); } catch { sig = null; prev = null; }
      const at = prev ? Date.parse(prev.at) : NaN;
      if (sig && prev && prev.ok === true && prev.sig === sig && Date.now() - at < fullTickMs()) {
        const quiet = { quiet: true, lastFull: prev.at };
        if (opts.recordCheck) {
          try { await opts.recordCheck('tick', true, { pins, ...quiet }); }
          catch (e) { log({ at: new Date().toISOString(), event: 'record-check', error: String(e && e.message).slice(0, 200) }); }
        }
        return c.json({ ok: true, pins, ...quiet });
      }
    }
    const s = store.check ? await store.check() : await current();
    tools = s.tools;
    const summary = { tools: s.tools.size, runnable: [...s.tools.values()].filter(t => t.runnable).length, passed: s.tests.passed, failed: s.tests.failed, untested: s.tests.untested, failing: s.tests.failing, pages: s.pages.length, pagesLoaded: s.pages.filter(p => p.loaded).length, testedAt: s.testedAt, build: env.RUNNER_BUILD || null };
    const k = opts.testKey ? await keyedCheck(publicOrigin(c), inProcess) : null;
    let team = null;
    if (opts.team) {
      let on = false;
      try { on = await opts.team.onTick(); } catch { /* setting unreadable: the team sits this tick out */ }
      // At most one tick round every 50 minutes, so calling /v1/tick again can't make the team run more often.
      if (on) { try { const l = await opts.team.last(); if (l && l.trigger === 'tick' && Date.now() - Date.parse(l.at) < 50 * 60000) on = false; } catch { on = false; } }
      if (on) { try { const t = await teamRun('tick'); team = { round: t.round, ok: t.ok, passed: t.passed, failed: t.failed, ms: t.ms }; } catch { team = { ok: false, error: 'E_TEAM' }; } }
    }
    if (opts.recordCheck) {
      const tickSig = s.signature || sig;
      try { await opts.recordCheck('tick', s.tests.failed === 0 && (!k || k.ok) && (!team || team.ok), { pins, selftest: summary, keyed: k, ...(team ? { team } : {}), ...(tickSig ? { sig: tickSig } : {}) }); }
      catch (e) { log({ at: new Date().toISOString(), event: 'record-check', error: String(e && e.message).slice(0, 200) }); }
    }
    return c.json({ ok: true, pins, selftest: summary, keyed: k, ...(team ? { team } : {}) });
  });

  // The runner team's latest report: counts, tool ids and times only, never inputs or answers.
  app.get('/v1/team', async (c) => {
    if (!opts.team) return c.json(err('E_UNAVAILABLE', 'The runner team is not set up here.'), 503);
    try { const r = await opts.team.latest(); return r ? c.json({ ok: true, latest: r }) : c.json({ ok: true, latest: null }); }
    catch { return c.json(err('E_UNAVAILABLE', 'The team report could not be read just now.'), 503); }
  });
  // Runs one team round now. Owner keys only: a buyer key can't start one.
  app.post('/v1/team/run', async (c) => {
    if (!opts.team) return c.json(err('E_UNAVAILABLE', 'The runner team is not set up here.'), 503);
    const g = await guard(c); if (g.res) return g.res;
    if (g.buyer) return c.json(err('E_FORBIDDEN', 'Only an owner key can start a team round.'), 403);
    try { return c.json({ ok: true, ...(await teamRun('manual')) }); }
    catch { return c.json(err('E_TEAM', 'The team round could not finish.'), 500); }
  });

  app.get('/robots.txt', (c) => c.text('User-agent: *\nAllow: /\n'));

  // The calling key's plan and credits. Owner keys are unmetered.
  app.get('/v1/usage', async (c) => {
    const g = await guard(c); if (g.res) return g.res;
    if (!g.buyer) return c.json({ ok: true, key: { label: g.label, plan: 'owner', unmetered: true } });
    buyerCache.delete(g.buyer);
    try { const st = await buyerStatus(g.buyer); return c.json({ ok: true, key: st.key }); }
    catch { return c.json(err('E_KEYS_UNAVAILABLE', 'Your key could not be checked just now. Try again shortly.'), 503); }
  });

  app.get('/v1/tools', async (c) => {
    const g = await guard(c); if (g.res) return g.res;
    const list = search(tools, c.req.query('q'), c.req.query('set'));
    return c.json({ ok: true, count: list.length, tools: list });
  });
  app.get('/v1/tools/:id', async (c) => {
    const g = await guard(c); if (g.res) return g.res;
    const t = tools.get(c.req.param('id'));
    return t ? c.json({ ok: true, tool: detail(t) }) : c.json(err('E_NOT_FOUND', 'No tool with that id.'), 404);
  });
  // PayPal settings come from the function's environment, or else from the runner_paypal_setting row
  // (sql/003_paypal_setting.sql), read at most once a minute. A failed read keeps the last good settings.
  let ppV = null, ppAt = 0, ppSig = null;
  async function paypalV() {
    const pp = opts.paypal;
    if (!pp) return null;
    if (pp.verifier) return pp.verifier;
    if (!pp.settings || Date.now() - ppAt < 60000) return ppV;
    ppAt = Date.now();
    try {
      const st = await pp.settings();
      const sig = st ? [st.client_id, st.client_secret, st.webhook_id, st.env].join('\n') : '';
      if (sig !== ppSig) {
        ppSig = sig;
        ppV = st ? paypalVerifier({ PAYPAL_CLIENT_ID: st.client_id, PAYPAL_CLIENT_SECRET: st.client_secret, PAYPAL_WEBHOOK_ID: st.webhook_id, PAYPAL_ENV: st.env }, pp.fetch) : null;
      }
    } catch { /* keep the last good settings */ }
    return ppV;
  }

  // PayPal payment notifications. No runner key: PayPal signs each one, and PayPal itself is asked to check that
  // signature before anything changes. Any failure answers non-2xx so PayPal sends it again; the database applies
  // each event id once, so a resend is harmless.
  app.post('/v1/paypal/webhook', async (c) => {
    const pp = opts.paypal, verifier = await paypalV();
    if (!pp || !verifier || !pp.apply) return c.json(err('E_PAYPAL_OFF', 'PayPal payments are not set up on this runner.'), 503);
    const len = Number(c.req.header('content-length') || 0);
    if (len > PAYPAL_MAX_BYTES) return c.json(err('E_TOO_LARGE', 'Notification too large.'), 413);
    const raw = new TextDecoder().decode(await c.req.arrayBuffer());
    if (raw.length > PAYPAL_MAX_BYTES) return c.json(err('E_TOO_LARGE', 'Notification too large.'), 413);
    let event;
    try { event = JSON.parse(raw); } catch { return c.json(err('E_JSON', 'The body is not valid JSON.'), 400); }
    if (!event || typeof event !== 'object' || typeof event.id !== 'string' || typeof event.event_type !== 'string') return c.json(err('E_EVENT', 'Not a PayPal event.'), 400);
    const at = new Date().toISOString();
    let ok;
    try { ok = await verifier.verify((n) => c.req.header(n), raw); }
    catch (e) { log({ at, event: 'paypal', type: event.event_type, error: 'E_VERIFY_UNAVAILABLE', detail: String(e && e.message).slice(0, 120) }); return c.json(err('E_VERIFY_UNAVAILABLE', 'Could not check this notification with PayPal just now.'), 503); }
    if (!ok) { log({ at, event: 'paypal', type: event.event_type, error: 'E_SIGNATURE' }); return c.json(err('E_SIGNATURE', 'PayPal did not confirm this notification.'), 400); }
    let result;
    try { result = await pp.apply(event); }
    catch (e) { log({ at, event: 'paypal', type: event.event_type, error: 'E_APPLY', detail: String(e && e.message).slice(0, 120) }); return c.json(err('E_APPLY', 'The payment could not be recorded just now.'), 500); }
    log({ at, event: 'paypal', type: event.event_type, result: String(result).slice(0, 120) });
    return c.json({ ok: true, result });
  });

  // Checkout (sql/005_checkout.sql): GET /checkout serves the page, /v1/checkout/config tells it the PayPal app and
  // plans, and /v1/checkout/claim hands over the buyer's key once PayPal itself says the subscription is ACTIVE.
  // None of these take a runner key. The key is shown once and never logged.
  const co = opts.checkout || null;
  const coHtml = co && co.html ? co.html : null;
  const coScripts = coHtml ? [...coHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => "'sha256-" + createHash('sha256').update(m[1]).digest('base64') + "'") : [];
  const coCsp = ["default-src 'none'", "script-src " + coScripts.join(' ') + " https://www.paypal.com https://*.paypal.com", "connect-src 'self' https://*.paypal.com",
    "frame-src https://www.paypal.com https://*.paypal.com", "img-src 'self' data: https://*.paypal.com https://*.paypalobjects.com",
    "style-src 'unsafe-inline' https://fonts.googleapis.com", "font-src https://fonts.gstatic.com", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; ');
  const ipOf = (c) => String(c.req.header('x-forwarded-for') || c.req.header('x-real-ip') || 'unknown').split(',')[0].trim().slice(0, 64);
  const claimLimit = (() => { const m = new Map(); return (ip) => {
    const k = Math.floor(Date.now() / 60000), ipKey = ip + ':' + k, allKey = '*:' + k;
    if (m.size > 5000) m.clear();
    const a = (m.get(ipKey) || 0) + 1, b = (m.get(allKey) || 0) + 1; m.set(ipKey, a); m.set(allKey, b);
    return a > 20 || b > 120; // per address and for the whole runner, per minute (per running copy)
  }; })();
  let coPlans = null, coPlansAt = 0;
  async function checkoutPlans() {
    if (coPlans && Date.now() - coPlansAt < 60000) return coPlans;
    coPlans = await co.plans(); coPlansAt = Date.now();
    return coPlans;
  }
  let coPacks = null, coPacksAt = 0;
  async function checkoutPacks() {
    if (coPacks && Date.now() - coPacksAt < 60000) return coPacks;
    coPacks = await co.packs(); coPacksAt = Date.now();
    return coPacks;
  }
  app.get('/checkout', (c) => {
    if (!coHtml) return c.json(err('E_NOT_FOUND', 'No such route.'), 404);
    c.header('Content-Security-Policy', coCsp);
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    return c.html(coHtml);
  });
  app.get('/v1/checkout/config', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!co) return c.json({ ok: true, client_id: null, plans: [] });
    const v = await paypalV();
    if (!v || !v.clientId) return c.json({ ok: true, client_id: null, plans: [] });
    try { return c.json({ ok: true, client_id: v.clientId, env: v.env, plans: await checkoutPlans(), packs: co.packs ? await checkoutPacks() : [] }); }
    catch (e) { log({ at: new Date().toISOString(), event: 'checkout-config', error: String(e && e.message).slice(0, 120) }); return c.json(err('E_UNAVAILABLE', 'Plans could not be read just now.'), 503); }
  });
  app.post('/v1/checkout/claim', async (c) => {
    c.header('Cache-Control', 'no-store');
    const v = await paypalV();
    if (!co || !v || !v.subscription) return c.json(err('E_PAYPAL_OFF', 'Checkout is not open yet.'), 503);
    if (claimLimit(ipOf(c))) return c.json(err('E_RATE_MINUTE', 'Too many tries this minute. Wait a moment and try again.'), 429);
    const body = await readJson(c, 4096);
    if (body.error) return c.json(body.error[1], body.error[0]);
    const id = body.value && body.value.subscription_id;
    if (typeof id !== 'string' || !/^I-[A-Z0-9]{6,40}$/.test(id)) return c.json(err('E_INPUT', 'Send {"subscription_id": "I-..."}.'), 400);
    const at = new Date().toISOString();
    let sub;
    try { sub = await v.subscription(id); }
    catch (e) { log({ at, event: 'checkout-claim', error: 'E_VERIFY_UNAVAILABLE', detail: String(e && e.message).slice(0, 120) }); return c.json(err('E_VERIFY_UNAVAILABLE', 'PayPal could not be asked just now.'), 503); }
    if (!sub) { log({ at, event: 'checkout-claim', error: 'E_NOT_FOUND' }); return c.json(err('E_NOT_FOUND', 'PayPal has no subscription with that id.'), 404); }
    let r;
    try { r = await co.claim(id, sub.plan_id, sub.status, sub.buyer); }
    catch (e) { log({ at, event: 'checkout-claim', error: 'E_APPLY', detail: String(e && e.message).slice(0, 120) }); return c.json(err('E_APPLY', 'Your key could not be made just now. Try again shortly.'), 500); }
    log({ at, event: 'checkout-claim', state: r.state, paypalStatus: sub.status.slice(0, 30), label: r.label || null }); // never the key
    if (r.state === 'unknown_plan') return c.json(err('E_PLAN', 'That PayPal plan is not sold here.'), 400);
    if (r.state === 'pending') return c.json({ ok: true, status: 'pending' });
    const plan = (await checkoutPlans().catch(() => [])).find(p => p.plan === r.plan);
    if (r.state === 'issued') return c.json({ ok: true, status: 'active', key: null, plan: r.plan, plan_name: plan ? plan.name : r.plan });
    return c.json({ ok: true, status: 'active', key: r.key, plan: r.plan, plan_name: plan ? plan.name : r.plan });
  });

  // Credit packs (sql/007_pack_checkout.sql): /pack-order makes the PayPal order at the price in the database, and
  // /pack-claim takes the payment and hands over a new key (shown once) or tops up the key whose label was given.
  app.post('/v1/checkout/pack-order', async (c) => {
    c.header('Cache-Control', 'no-store');
    const v = await paypalV();
    if (!co || !co.packs || !v || !v.createOrder) return c.json(err('E_PAYPAL_OFF', 'Checkout is not open yet.'), 503);
    if (claimLimit(ipOf(c))) return c.json(err('E_RATE_MINUTE', 'Too many tries this minute. Wait a moment and try again.'), 429);
    const body = await readJson(c, 4096);
    if (body.error) return c.json(body.error[1], body.error[0]);
    const b = body.value || {};
    const label = b.label == null || b.label === '' ? null : String(b.label).trim().toLowerCase();
    if (label !== null && !/^[0-9a-f]{8}$/.test(label)) return c.json(err('E_LABEL', 'A key label is the 8 letters and digits right after fin_ in your key.'), 400);
    const at = new Date().toISOString();
    let pack;
    try { pack = (await checkoutPacks()).find(p => String(p.price) === String(b.pack)); }
    catch (e) { log({ at, event: 'pack-order', error: 'E_UNAVAILABLE', detail: String(e && e.message).slice(0, 120) }); return c.json(err('E_UNAVAILABLE', 'Packs could not be read just now.'), 503); }
    if (!pack) return c.json(err('E_PACK', 'That credit pack is not sold here.'), 400);
    if (label !== null) {
      let ok;
      try { ok = await co.labelOk(label); } catch (e) { log({ at, event: 'pack-order', error: 'E_UNAVAILABLE', detail: String(e && e.message).slice(0, 120) }); return c.json(err('E_UNAVAILABLE', 'Your key could not be checked just now.'), 503); }
      if (!ok) return c.json(err('E_LABEL', 'No active key has that label. Leave it empty to get a new key.'), 400);
    }
    let id;
    try { id = await v.createOrder({ price: pack.price, credits: pack.credits, customId: 'finpack:' + (label || 'new') }); }
    catch (e) { log({ at, event: 'pack-order', error: 'E_PAYPAL', detail: String(e && e.message).slice(0, 120) }); return c.json(err('E_PAYPAL', 'PayPal could not start the payment just now.'), 503); }
    log({ at, event: 'pack-order', price: pack.price, topUp: label !== null });
    return c.json({ ok: true, order_id: id });
  });
  app.post('/v1/checkout/pack-claim', async (c) => {
    c.header('Cache-Control', 'no-store');
    const v = await paypalV();
    if (!co || !co.packClaim || !v || !v.captureOrder) return c.json(err('E_PAYPAL_OFF', 'Checkout is not open yet.'), 503);
    if (claimLimit(ipOf(c))) return c.json(err('E_RATE_MINUTE', 'Too many tries this minute. Wait a moment and try again.'), 429);
    const body = await readJson(c, 4096);
    if (body.error) return c.json(body.error[1], body.error[0]);
    const id = body.value && body.value.order_id;
    if (typeof id !== 'string' || !/^[A-Z0-9]{10,40}$/.test(id)) return c.json(err('E_INPUT', 'Send {"order_id": "..."}.'), 400);
    const at = new Date().toISOString();
    let cap;
    try { cap = await v.captureOrder(id); }
    catch (e) { log({ at, event: 'pack-claim', error: 'E_VERIFY_UNAVAILABLE', detail: String(e && e.message).slice(0, 120) }); return c.json(err('E_VERIFY_UNAVAILABLE', 'PayPal could not be asked just now.'), 503); }
    if (!cap) { log({ at, event: 'pack-claim', error: 'E_NOT_FOUND' }); return c.json(err('E_NOT_FOUND', 'PayPal has no order with that id.'), 404); }
    if (cap.declined) { log({ at, event: 'pack-claim', error: 'E_DECLINED', issue: cap.declined }); return c.json(err('E_DECLINED', 'PayPal did not take this payment, so nothing was charged. Try again or pick another way to pay.'), 402); }
    if (!cap.capture_id) { log({ at, event: 'pack-claim', state: 'pending', paypalStatus: cap.order_status.slice(0, 30) }); return c.json({ ok: true, status: 'pending' }); }
    let r;
    try { r = await co.packClaim(cap.capture_id, cap.order_id, cap.status, cap.amount, cap.currency, cap.custom_id, cap.buyer); }
    catch (e) { log({ at, event: 'pack-claim', error: 'E_APPLY', detail: String(e && e.message).slice(0, 120) }); return c.json(err('E_APPLY', 'Your credits could not be added just now. Try again shortly.'), 500); }
    log({ at, event: 'pack-claim', state: r.state, paypalStatus: cap.status.slice(0, 30), label: r.label || null }); // never the key
    if (r.state === 'pending' || r.state === 'waiting') return c.json({ ok: true, status: 'pending' });
    if (r.state === 'new') return c.json({ ok: true, status: 'paid', key: r.key, label: r.label, credits: Number(r.credits) });
    if (r.state === 'topped_up') return c.json({ ok: true, status: 'paid', key: null, topped_up: true, label: r.label, credits: Number(r.credits) });
    if (r.state === 'applied') return c.json({ ok: true, status: 'paid', key: null, already: true, label: r.label, credits: Number(r.credits) });
    return c.json(err('E_PACK', 'This payment does not match a credit pack sold here. Write to us with your PayPal receipt.'), 400);
  });

  app.post('/v1/tools/:id/run', async (c) => {
    const g = await guard(c); if (g.res) return g.res;
    const id = c.req.param('id');
    const body = await readJson(c, takesFiles(tools.get(id)) ? LIMITS.fileRequestBytes : LIMITS.requestBytes);
    if (body.error) return c.json(body.error[1], body.error[0]);
    const r = await runTool(id, body.value, g, 'http');
    return c.json(r.body, r.status);
  });

  // MCP door: Streamable HTTP, stateless, JSON responses, POST only. The runner key is required here too.
  const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
  const MCP_TOOLS = [
    { name: 'search_tools', title: 'Search Finister tools',
      description: 'Find Finister calculators and developer tools by words in their name, description or specifications. Returns ids to pass to describe_tool and run_tool.',
      inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Words to look for, e.g. "iban check digit"' }, set: { type: 'integer', description: 'Only tools from this set number' }, limit: { type: 'integer', minimum: 1, maximum: 50 } } },
      annotations: { readOnlyHint: true, openWorldHint: false } },
    { name: 'describe_tool', title: 'Describe a Finister tool',
      description: "Get one tool's input schema, output schema, an example input and output, and its specifications.",
      inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Tool id, e.g. fgt.set44.check-digit-desk' } }, required: ['id'] },
      annotations: { readOnlyHint: true, openWorldHint: false } },
    { name: 'run_tool', title: 'Run a Finister tool',
      description: "Run one tool with a JSON input that matches its input schema (see describe_tool). Returns the tool's answer.",
      inputSchema: { type: 'object', properties: { id: { type: 'string' }, input: { type: 'object', description: 'The tool input as a JSON object' } }, required: ['id', 'input'] },
      annotations: { readOnlyHint: true, openWorldHint: false } },
  ];
  const toolResult = (o, isError) => ({ content: [{ type: 'text', text: JSON.stringify(o) }], structuredContent: o, ...(isError ? { isError: true } : {}) });
  async function mcpCall(msg, who) {
    const { method, params = {} } = msg;
    if (method === 'initialize') {
      const v = MCP_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : MCP_VERSIONS[1];
      return { protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'finister-tools', title: 'Finister tools', version: '0.2.0' },
        instructions: 'Use search_tools to find a tool, describe_tool to see its input, then run_tool. Tools are by Finister Global Trust.' };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: MCP_TOOLS };
    if (method === 'tools/call') {
      const a = params.arguments || {};
      if (params.name === 'search_tools') { const list = search(tools, a.query, a.set, Math.min(50, Math.max(1, a.limit || 20))); return toolResult({ count: list.length, tools: list }); }
      if (params.name === 'describe_tool') { const t = tools.get(a.id); return t ? toolResult({ tool: detail(t) }) : toolResult(err('E_NOT_FOUND', 'No tool with that id.'), true); }
      if (params.name === 'run_tool') {
        if (typeof a.id !== 'string') return toolResult(err('E_INPUT', 'Pass the tool id as "id".'), true);
        if (Buffer.byteLength(JSON.stringify(a.input ?? {})) > (takesFiles(tools.get(a.id)) ? LIMITS.fileRequestBytes : LIMITS.requestBytes)) return toolResult(err('E_TOO_LARGE', 'Input is too large.'), true);
        const r = await runTool(a.id, a.input, who, 'mcp');
        return toolResult(r.body, !r.body.ok);
      }
      throw Object.assign(new Error('Unknown tool: ' + params.name), { rpc: -32602 });
    }
    throw Object.assign(new Error('Method not found: ' + method), { rpc: -32601 });
  }
  app.post('/mcp', async (c) => {
    const g = await guard(c); if (g.res) return g.res;
    const body = await readJson(c, LIMITS.fileRequestBytes);
    if (body.error) return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: body.error[1].errors[0].message } }, body.error[0]);
    const batch = Array.isArray(body.value), msgs = batch ? body.value : [body.value];
    const replies = [];
    for (const m of msgs) {
      if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') { if (m && m.id !== undefined && m.method === undefined) continue; replies.push({ jsonrpc: '2.0', id: m && m.id !== undefined ? m.id : null, error: { code: -32600, message: 'Invalid request' } }); continue; }
      if (m.id === undefined) continue; // notification
      try { replies.push({ jsonrpc: '2.0', id: m.id, result: await mcpCall(m, g) }); }
      catch (e) { replies.push({ jsonrpc: '2.0', id: m.id, error: { code: e.rpc || -32603, message: e.rpc ? e.message : 'Internal error' } }); }
    }
    if (!replies.length) return c.body(null, 202);
    return c.json(batch ? replies : replies[0]);
  });
  app.on(['GET', 'DELETE'], '/mcp', (c) => c.json(err('E_METHOD', 'Use POST for /mcp.'), 405));

  return app;
}
