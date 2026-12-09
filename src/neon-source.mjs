// Reads the tool list, the page pins and key hashes from this branch's Postgres (Neon's HTTP SQL), fetches
// pinned page code from the repository, and writes each tool's runner test result back to finister_tools.
// The runner reads key hashes only; the keys themselves never leave the database.
// Finister Global Trust, founder Marque Treyvaughn Finister.

export function neonSql(url) {
  if (!url) throw new Error('DATABASE_URL is not set');
  const host = new URL(url).hostname.replace(/^[^.]+\./, 'api.');
  return async (query, params = []) => {
    const r = await fetch(`https://${host}/sql`, { method: 'POST', headers: { 'Neon-Connection-String': url, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, params }) });
    if (!r.ok) throw new Error('database answered ' + r.status);
    return (await r.json()).rows;
  };
}

// Every query returns one JSON text value, so types come back exactly as Postgres made them.
async function one(sql, query, params) { const rows = await sql(query, params); return JSON.parse(rows[0].j); }

export function neonSource(env, fetchImpl = fetch) {
  const sql = neonSql(env.DATABASE_URL);
  const repo = env.RUNNER_REPO || 'marquefin/Finister-tools';
  return {
    rows: () => one(sql, `select coalesce(json_agg(t order by t.tool_id), '[]')::text j from (select tool_id, name, version, set_number, set_name, description, specs, input_schema, output_schema, example, credit, page_url, artifact_slug, copy_of, test_status, runner_status, runner_error from public.finister_tools) t`),
    pages: () => one(sql, `select coalesce(json_agg(p order by p.page_url), '[]')::text j from (select page_url, sha256, commit, path from public.runner_pages) p`),
    keyHashes: () => one(sql, `select coalesce(json_agg(encode(digest(key, 'sha256'), 'hex')), '[]')::text j from public.runner_key`),
    async signature() {
      const s = await one(sql, `select json_build_object(
          'rows', (select md5(coalesce(string_agg(tool_id || '|' || coalesce(copy_of, '') || '|' || updated_at::text, ',' order by tool_id), '')) from public.finister_tools),
          'pages', (select md5(coalesce(string_agg(page_url || '|' || sha256 || '|' || commit, ',' order by page_url), '')) from public.runner_pages),
          'keys', (select coalesce(json_agg(encode(digest(key, 'sha256'), 'hex')), '[]') from public.runner_key))::text j`);
      return { data: s.rows + ':' + s.pages, keys: s.keys };
    },
    async code(p) {
      if (!/^[0-9a-f]{40}$/.test(p.commit) || !/^pages\/[A-Za-z0-9_-]+\.json$/.test(p.path)) throw new Error('bad pin');
      const r = await fetchImpl(`https://raw.githubusercontent.com/${repo}/${p.commit}/${p.path}`);
      if (!r.ok) throw new Error('repository answered ' + r.status);
      return await r.text();
    },
    writeStatus: (list) => sql(`update public.finister_tools f set runner_status = v.s, runner_error = v.e, runner_checked_at = now()
      from json_to_recordset($1::json) as v(id text, s text, e text) where f.tool_id = v.id`, [JSON.stringify(list)]),
    // Pins every page listed in pages/index.json on the repository's main branch to main's current commit,
    // where it is new or its file changed. Pushing a packed page is all a builder has to do.
    async autoPin() {
      const head = await fetchImpl(`https://api.github.com/repos/${repo}/commits/main`, { headers: { 'User-Agent': 'finister-runner', Accept: 'application/vnd.github+json' } });
      if (!head.ok) throw new Error('github answered ' + head.status);
      const commit = (await head.json()).sha;
      if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('no commit');
      // GitHub can answer with an older main for a while after a push. Pins only move forward:
      // if main is behind the newest pinned commit, leave every pin as it is.
      const last = (await one(sql, `select coalesce(json_agg(commit order by pinned_at desc), '[]')::text j from (select commit, pinned_at from public.runner_pages order by pinned_at desc limit 1) x`))[0];
      if (last && last !== commit && /^[0-9a-f]{40}$/.test(last)) {
        const cmp = await fetchImpl(`https://api.github.com/repos/${repo}/compare/${last}...${commit}`, { headers: { 'User-Agent': 'finister-runner', Accept: 'application/vnd.github+json' } });
        if (cmp.ok && (await cmp.json()).status === 'behind') return { commit, listed: 0, pinned: 0, stale: true };
      }
      const idx = await fetchImpl(`https://raw.githubusercontent.com/${repo}/${commit}/pages/index.json`);
      if (!idx.ok) throw new Error('index answered ' + idx.status);
      const list = (await idx.json()).filter(e => /^https:\/\/claude\.ai\/artifact\/[A-Za-z0-9_-]{6,64}$/.test(e.page_url) && /^pages\/[A-Za-z0-9_-]+\.json$/.test(e.path) && /^[0-9a-f]{64}$/.test(e.sha256))
        .map(e => ({ page_url: e.page_url, path: e.path, sha256: e.sha256 }));
      const rows = await sql(`insert into public.runner_pages (page_url, path, sha256, commit)
        select v.page_url, v.path, v.sha256, $2 from json_to_recordset($1::json) as v(page_url text, path text, sha256 text)
        on conflict (page_url) do update set path = excluded.path, sha256 = excluded.sha256, commit = excluded.commit, pinned_at = now()
        where (runner_pages.sha256, runner_pages.path) is distinct from (excluded.sha256, excluded.path)
        returning page_url`, [JSON.stringify(list), commit]);
      return { commit, listed: list.length, pinned: rows.length };
    },
    // The last full scheduled tick that recorded its signature: when it ran, whether it passed, and the signature
    // of the tool list and pins it checked. A few hundred bytes; the tick uses it to skip reading the tool list.
    lastTick: async () => { const r = await sql(`select json_build_object('at', at, 'ok', ok, 'sig', detail->>'sig')::text j from public.runner_checks
      where kind = 'tick' and detail ? 'sig' order by id desc limit 1`); return r[0] ? JSON.parse(r[0].j) : null; },
    // Keeps the latest scheduled checks (the last 500) so their results can be read from the database.
    recordCheck: (kind, ok, detail) => sql(`with ins as (insert into public.runner_checks (kind, ok, detail) values ($1, $2, $3::jsonb) returning id)
      delete from public.runner_checks where id < (select max(id) - 500 from public.runner_checks)`, [kind, ok, JSON.stringify(detail)]),
    // Buyer keys (runner_buyer_key): looked up and charged by SHA-256 hash only. See sql/001_buyer_keys.sql.
    buyers: {
      status: async (hash) => JSON.parse((await sql(`select public.runner_key_status($1)::text j`, [hash]))[0].j),
      charge: async (hash, credits) => JSON.parse((await sql(`select public.runner_charge($1, $2)::text j`, [hash, credits]))[0].j),
      refund: async (hash, c) => (await sql(`select public.runner_refund($1, $2, $3, $4::timestamptz) j`, [hash, c.fromMonthly, c.fromBalance, c.periodStart]))[0].j,
    },
    // Applies one PayPal notification that PayPal has already confirmed. See sql/002_paypal.sql.
    // PayPal app settings, when they are kept in the database rather than the function's environment.
    paypalSettings: async () => (await sql(`select client_id, client_secret, webhook_id, env from public.runner_paypal_setting where id = 1`))[0] || null,
    paypalApply: async (event) => (await sql(`select public.runner_paypal_apply($1::jsonb) j`, [JSON.stringify(event)]))[0].j,
    // Checkout (sql/005_checkout.sql): the plans on sale, and making a subscription's key once PayPal says it is ACTIVE.
    checkoutPlans: async () => JSON.parse((await sql(`select public.runner_paypal_checkout_plans()::text j`))[0].j),
    checkoutClaim: async (id, planId, status, buyer) => (await sql(`select state, key, label, plan from public.runner_paypal_claim($1, $2, $3, $4)`, [id, planId, status, buyer]))[0],
    // Credit packs (sql/007_pack_checkout.sql): what's on sale, whether a label can be topped up, and applying a capture.
    checkoutPacks: async () => JSON.parse((await sql(`select public.runner_paypal_checkout_packs()::text j`))[0].j),
    labelOk: async (label) => !!(await sql(`select public.runner_paypal_label_ok($1) j`, [label]))[0].j,
    packClaim: async (captureId, orderId, status, amount, currency, customId, buyer) => (await sql(`select state, key, label, credits from public.runner_paypal_pack_apply($1, $2, $3, nullif($4, '')::numeric, $5, $6, $7, 'checkout')`, [captureId, orderId, status, amount, currency, customId, buyer]))[0],
    // The runner team (sql/004_runner_team.sql): whether it runs on the hourly tick, the last round, and saving a round.
    team: {
      onTick: async () => { const r = await sql(`select on_tick from public.runner_team_setting where id = 1`); return !!(r[0] && r[0].on_tick); },
      last: async () => JSON.parse((await sql(`select public.runner_team_last()::text j`))[0].j),
      record: async (round) => (await sql(`select public.runner_team_record($1::jsonb) j`, [JSON.stringify(round)]))[0].j,
      latest: async () => { const r = await sql(`select row_to_json(x)::text j from (select id, finished_at, trigger, ok, report, passed, failed, runnable, ms, supervisor->'perRunner' as runners, supervisor->'problems' as problems from public.runner_team_round order by id desc limit 1) x`); return r[0] ? JSON.parse(r[0].j) : null; },
    },
    // For the keyed end-to-end check only: the first key, used on this runner's own address and never returned.
    testKey: async () => { const k = await one(sql, `select coalesce(json_agg(key order by id), '[]')::text j from public.runner_key`); return k[0] || null; },
  };
}
