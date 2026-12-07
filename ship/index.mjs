// Finister Global Trust Ship: the server half of the Ship. It works the Ship's order queue (runner team
// rounds, runner status, single calculator runs), keeps a copy of each pinned calculator page's code in the
// database so the Ship page can run calculators in the browser, and keeps each agent's tool list in step with
// agents/<agent>.json in the repository. It changes nothing outside its own ship_* tables, except that a
// team_round order asks the runner for one team round, the same round the runner already runs hourly.
// Finister Global Trust, founder Marque Treyvaughn Finister.

const RUNNER = (process.env.RUNNER_URL || 'https://br-sweet-glade-bdk1d7x0-tools.compute.c-8.us-east-2.aws.neon.tech').replace(/\/$/, '');
const REPO = process.env.SHIP_REPO || 'marquefin/Finister-tools';
const NAME = 'Finister Ship';
const AGENTS = ['guard', 'assistant', 'sailor', 'soldier'];
const PAGES_PER_WATCH = 40;
const ORDERS_PER_WATCH = 5;
const TEAM_GAP_MIN = 50;
const MANIFEST_EVERY_H = 3;
const T = (ms) => AbortSignal.timeout(ms);
const clip = (s, n = 200) => String(s && s.message || s).slice(0, n);

export async function sql(query, params = []) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const host = new URL(url).hostname.replace(/^[^.]+\./, 'api.');
  const r = await fetch(`https://${host}/sql`, { method: 'POST', headers: { 'Neon-Connection-String': url, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, params }), signal: T(20000) });
  if (!r.ok) throw new Error('database answered ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return (await r.json()).rows;
}

// ---- Runner ----
let keyCache = null;
async function runnerKey() {
  if (keyCache) return keyCache;
  const rows = await sql('select key from runner_key where label = $1 order by id limit 1', [NAME]);
  if (!rows.length) throw new Error('no runner key labeled ' + NAME);
  return (keyCache = rows[0].key);
}
async function runner(path, { method = 'GET', body, auth = false, ms = 30000 } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (auth) headers.authorization = 'Bearer ' + await runnerKey();
  const r = await fetch(RUNNER + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: T(ms) });
  const j = await r.json().catch(() => null);
  return { status: r.status, j };
}

// ---- Page code mirror ----
const hex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
export async function sha256(text) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))); }

export async function syncPages(limit = PAGES_PER_WATCH, fetchImpl = fetch) {
  const need = await sql(`select p.path, p.sha256, p.commit from runner_pages p left join ship_page_code c on c.path = p.path
    where c.path is null or c.sha256 <> p.sha256 order by p.pinned_at desc limit $1`, [limit]);
  const out = { checked: need.length, copied: 0, failed: [] };
  for (const p of need) {
    try {
      if (!/^[0-9a-f]{40}$/.test(p.commit) || !/^pages\/[A-Za-z0-9_-]+\.json$/.test(p.path)) throw new Error('bad pin');
      const r = await fetchImpl(`https://raw.githubusercontent.com/${REPO}/${p.commit}/${p.path}`, { signal: T(20000) });
      if (!r.ok) throw new Error('repository answered ' + r.status);
      const code = await r.text();
      if ((await sha256(code)) !== String(p.sha256).toLowerCase()) throw new Error('file does not match its pin');
      await sql(`insert into ship_page_code (path, sha256, commit, code, bytes) values ($1, $2, $3, $4, $5)
        on conflict (path) do update set sha256 = excluded.sha256, commit = excluded.commit, code = excluded.code, bytes = excluded.bytes, fetched_at = now()`,
        [p.path, p.sha256, p.commit, code, new TextEncoder().encode(code).length]);
      out.copied++;
    } catch (e) { out.failed.push({ path: p.path, error: clip(e, 120) }); }
  }
  const left = await sql(`select count(*)::int n from runner_pages p left join ship_page_code c on c.path = p.path where c.path is null or c.sha256 <> p.sha256`);
  out.left = left[0].n;
  return out;
}

// ---- Agent tool lists ----
// Naming rules give every agent a starting list; agents/<agent>.json in the repository adds to it as new sets land.
const RULES = {
  sailor: String.raw`(^fgt\.sailor\.)|(nautical|vessel|maritime|tide|tidal|ais\y|colregs|metar|nmea|celestial|sextant|compass|deviation|seawater|epirb|beacon|rhumb|geodesic|grib|squat|ukc|mmsi|wmm)`,
  soldier: String.raw`(^fgt\.soldier\.)|(\ycsp\y|content.security|hsts|cors|x\.?509|certificate|saml|jwt|oauth|openapi|\ytls\y|ja4|ja3|sigma|yara|stix|ocsf|cvss|capa\y|cacao|openc2|evtx|tlsh|ssdeep|dsse|in.toto|slsa|\ycpe\y|epss|ssvc|suricata|auditd|capeff|\ymisp\y|mgrs|gnss|klv|nvis|wbgt)`,
  guard: String.raw`(dmarc|\yspf\y|dkim|mta.sts|\ycaa\y|\ydns\y|dnssec|bimi|security\.txt|\ycsp\y|hsts|\ytls\y|cookie|subresource|\ysri\y|spoof|phish)`,
  assistant: String.raw`(llms\.txt|json.ld|robots|token|\ycel\y|ucum|json.schema|json.rpc|jsonrpc|openapi|a2a|agent.card|arazzo|gbnf|smt.lib|interval|uncertainty|citation|annotation)`,
};
export async function syncAgents(fetchImpl = fetch) {
  const out = { rule: {}, manifest: {} };
  for (const a of AGENTS) {
    const rows = await sql(`with del as (delete from ship_agent_tools where agent = $1 and source = 'rule'),
      pick as (select tool_id from finister_tools where runner_status = 'passed' and copy_of is null
        and (tool_id ~* $2 or (name || ' ' || coalesce(description, '') || ' ' || coalesce(array_to_string(specs, ' '), '')) ~* $2)
        order by set_number desc nulls last, tool_id limit 80)
      insert into ship_agent_tools (agent, tool_id, why, source) select $1, tool_id, 'matches the ' || $1 || ' naming rule', 'rule' from pick
      on conflict (agent, tool_id) do nothing returning tool_id`, [a, RULES[a]]);
    out.rule[a] = rows.length;
    try {
      const r = await fetchImpl(`https://raw.githubusercontent.com/${REPO}/main/agents/${a}.json`, { signal: T(15000) });
      if (r.status === 404) { out.manifest[a] = 'none yet'; continue; }
      if (!r.ok) throw new Error('repository answered ' + r.status);
      const m = await r.json();
      const list = (Array.isArray(m && m.tools) ? m.tools : []).filter((t) => t && typeof t.id === 'string' && /^[\w.\-]{1,200}$/.test(t.id))
        .map((t) => ({ id: t.id, why: typeof t.why === 'string' ? t.why.slice(0, 300) : null }));
      const ins = await sql(`insert into ship_agent_tools (agent, tool_id, why, source)
        select $1, v.id, v.why, 'manifest' from json_to_recordset($2::json) as v(id text, why text)
        where exists (select 1 from finister_tools f where f.tool_id = v.id)
        on conflict (agent, tool_id) do update set why = coalesce(excluded.why, ship_agent_tools.why), source = 'manifest'
        returning tool_id`, [a, JSON.stringify(list)]);
      out.manifest[a] = ins.length;
    } catch (e) { out.manifest[a] = 'error: ' + clip(e, 100); }
  }
  return out;
}

// ---- Orders ----
async function teamRound() {
  const last = await sql(`select id, started_at, trigger, extract(epoch from now() - started_at)::int as age from runner_team_round order by id desc limit 1`);
  if (last.length && last[0].age < TEAM_GAP_MIN * 60) {
    const mins = Math.round(last[0].age / 60);
    return { status: 'refused', summary: `The runner team ran round ${last[0].id} ${mins} minutes ago. To keep the database load gentle the Ship waits ${TEAM_GAP_MIN} minutes between rounds; the hourly round runs at 7 past.`, result: { last_round: last[0].id, minutes_ago: mins } };
  }
  await runner('/v1/health', { ms: 45000 }).catch(() => null);
  const r = await runner('/v1/team/run', { method: 'POST', body: {}, auth: true, ms: 240000 });
  if (r.status !== 200 || !r.j || r.j.ok === undefined) return { status: 'failed', summary: `The runner answered ${r.status}.`, result: { status: r.status, error: r.j && r.j.errors ? r.j.errors : null } };
  const j = r.j;
  const failing = (j.problems || []).slice(0, 10);
  return { status: 'done', summary: `Round ${j.round ?? '?'}: ${j.passed} passed, ${j.failed} failed${failing.length ? ' (' + failing.map((p) => p.tool).filter(Boolean).slice(0, 5).join(', ') + ')' : ''}, ${Math.round((j.ms || 0) / 1000)} s.`,
    result: { round: j.round, ok: j.ok, passed: j.passed, failed: j.failed, ms: j.ms, runners: j.runners, problems: failing } };
}
async function status() {
  await runner('/v1/health', { ms: 45000 }).catch(() => null);
  const [h, s] = await Promise.all([runner('/v1/health'), runner('/v1/selftest')]);
  const st = s.j || {};
  return { status: h.status === 200 ? 'done' : 'failed', summary: `Runner ${h.status === 200 ? 'up' : 'answered ' + h.status}: ${st.tools ?? '?'} tools, ${st.passed ?? '?'} passed, ${st.failed ?? '?'} failed, ${st.untested ?? '?'} untested.`,
    result: { health: h.j, selftest: { tools: st.tools, runnable: st.runnable, passed: st.passed, failed: st.failed, untested: st.untested, failing: st.failing, testedAt: st.testedAt } } };
}
async function runTool(args) {
  const id = args && typeof args.tool_id === 'string' ? args.tool_id : '';
  if (!/^[\w.\-]{1,200}$/.test(id)) return { status: 'refused', summary: 'No valid tool id.', result: null };
  const input = args && args.input && typeof args.input === 'object' && !Array.isArray(args.input) ? args.input : {};
  await runner('/v1/health', { ms: 45000 }).catch(() => null);
  const r = await runner('/v1/tools/' + encodeURIComponent(id) + '/run', { method: 'POST', body: input, auth: true });
  const ok = r.status === 200 && r.j && r.j.ok;
  return { status: ok ? 'done' : 'failed', summary: ok ? `Ran ${id} on the runner.` : `The runner answered ${r.status}${r.j && r.j.errors && r.j.errors[0] ? ' ' + (r.j.errors[0].code || '') : ''}.`, result: r.j };
}
export async function workOrders(limit = ORDERS_PER_WATCH) {
  const done = [];
  for (let i = 0; i < limit; i++) {
    const rows = await sql(`update ship_orders set status = 'running', started_at = now() where id = (
      select id from ship_orders where status = 'queued' order by requested_at limit 1 for update skip locked) returning id, kind, args`);
    if (!rows.length) break;
    const o = rows[0];
    let res;
    try {
      if (o.kind === 'team_round') res = await teamRound();
      else if (o.kind === 'status') res = await status();
      else if (o.kind === 'run_tool') res = await runTool(o.args);
      else if (o.kind === 'sync') { const p = await syncPages(PAGES_PER_WATCH); const a = await syncAgents(); res = { status: 'done', summary: `Copied ${p.copied} page${p.copied === 1 ? '' : 's'} (${p.left} still to copy); agent lists refreshed.`, result: { pages: p, agents: a } }; }
      else res = { status: 'refused', summary: 'Unknown order.', result: null };
    } catch (e) { res = { status: 'failed', summary: clip(e), result: null }; }
    await sql(`update ship_orders set status = $2, summary = $3, result = $4::jsonb, finished_at = now() where id = $1`, [o.id, res.status, res.summary, JSON.stringify(res.result)]);
    done.push({ id: o.id, kind: o.kind, status: res.status });
  }
  return done;
}

// ---- Scheduled watch ----
async function log(kind, ok, summary, detail) { await sql('insert into ship_log (kind, ok, summary, detail) values ($1, $2, $3, $4::jsonb)', [kind, ok, summary, JSON.stringify(detail || null)]); }
export async function watch() {
  const out = {};
  out.orders = await workOrders();
  const pend = await sql(`select count(*)::int n from runner_pages p left join ship_page_code c on c.path = p.path where c.path is null or c.sha256 <> p.sha256`);
  if (pend[0].n > 0) { out.pages = await syncPages(); await log('pages', out.pages.failed.length === 0, `Copied ${out.pages.copied} calculator page${out.pages.copied === 1 ? '' : 's'}; ${out.pages.left} left.`, out.pages); }
  const lastM = await sql(`select coalesce(extract(epoch from now() - max(at)) / 3600, 999) h from ship_log where kind = 'agents'`);
  if (Number(lastM[0].h) >= MANIFEST_EVERY_H) { out.agents = await syncAgents(); await log('agents', true, 'Agent tool lists refreshed.', out.agents); }
  const lastAi = await sql(`select coalesce(extract(epoch from now() - max(at)) / 3600, 999) h from ship_log where kind = 'ai'`);
  if (Number(lastAi[0].h) >= 24) { out.ai = await aiProbe().catch((e) => ({ ok: false, error: clip(e) })); await log('ai', !!(out.ai.chat && out.ai.chat.status === 200), 'AI Gateway check: ' + (out.ai.chat ? out.ai.chat.model + ' answered ' + (out.ai.chat.status ?? 'nothing') : (out.ai.gateway || 'not available')), out.ai); }
  if (out.orders.length) await log('orders', out.orders.every((o) => o.status !== 'failed'), `Worked ${out.orders.length} order${out.orders.length === 1 ? '' : 's'}.`, out.orders);
  return out;
}

export default {
  async fetch(request) {
    const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
    if (path === '/') return Response.json({ ok: true, name: NAME });
    try {
      if (path === '/watch') return Response.json({ ok: true, ...(await watch()) });
      if (path === '/ai/probe') return Response.json(await aiProbe());
    } catch (e) { return Response.json({ ok: false, error: clip(e) }, { status: 500 }); }
    return Response.json({ ok: false }, { status: 404 });
  },
};

// ---- AI Gateway check: which models answer here, without spending. Says only status codes and model names. ----
async function aiProbe() {
  const base = (process.env.NEON_AI_GATEWAY_BASE_URL || '').replace(/\/$/, '');
  const tok = process.env.NEON_AI_GATEWAY_TOKEN;
  if (!base || !tok) return { ok: false, gateway: 'not available in this function' };
  const h = { authorization: 'Bearer ' + tok, 'content-type': 'application/json' };
  const out = { ok: true };
  try { const m = await fetch(base + '/v1/models', { headers: h, signal: T(15000) }); const j = await m.json().catch(() => null); out.models = { status: m.status, ids: j && Array.isArray(j.data) ? j.data.map((x) => x.id).slice(0, 80) : null }; } catch (e) { out.models = { error: clip(e) }; }
  const model = process.env.SHIP_AI_PROBE_MODEL || 'gemini-4-hydrogen';
  try {
    const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: h, body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'Reply with the word ready.' }] }), signal: T(30000) });
    const j = await r.json().catch(() => null);
    out.chat = { model, status: r.status, reply: j && j.choices && j.choices[0] && j.choices[0].message ? String(j.choices[0].message.content).slice(0, 40) : null, error: j && j.error ? clip(j.error.message || j.error, 160) : null };
  } catch (e) { out.chat = { model, error: clip(e) }; }
  return out;
}
