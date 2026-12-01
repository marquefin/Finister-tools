// Neon Functions entry for the Finister tool runner.
// The runner itself is too large to upload from where it is built, so it is stored, brotli-compressed
// and base64 encoded, in this branch's Postgres table runner_bundle. On a cold start this loader reads
// the parts for the build pinned in RUNNER_BUNDLE_SHA256, checks the SHA-256 of the result, and only
// then imports it. A changed or partial bundle fails the check and is never run.
// Finister Global Trust, founder Marque Treyvaughn Finister.
import { createHash } from 'node:crypto';
import { brotliDecompressSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

async function sql(query, params) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const host = new URL(url).hostname.replace(/^[^.]+\./, 'api.');
  const r = await fetch(`https://${host}/sql`, { method: 'POST', headers: { 'Neon-Connection-String': url, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, params }) });
  if (!r.ok) throw new Error('database answered ' + r.status);
  return (await r.json()).rows;
}

async function load() {
  const want = String(process.env.RUNNER_BUNDLE_SHA256 || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want)) throw new Error('RUNNER_BUNDLE_SHA256 is not set');
  const rows = await sql('select part, data from runner_bundle where sha256 = $1 order by part', [want]);
  if (!rows.length) throw new Error('no bundle stored for that hash');
  rows.forEach((r, i) => { if (Number(r.part) !== i) throw new Error('bundle part ' + i + ' is missing'); });
  const code = brotliDecompressSync(Buffer.from(rows.map(r => r.data).join(''), 'base64'));
  if (createHash('sha256').update(code).digest('hex') !== want) throw new Error('bundle hash does not match');
  const file = join(tmpdir(), `finister-runner-${want}.mjs`);
  writeFileSync(file, code);
  return (await import(pathToFileURL(file).href)).default;
}

let ready = null;
export default {
  async fetch(request) {
    if (!ready) ready = load().catch((e) => { ready = null; throw e; });
    let app;
    try { app = await ready; }
    catch (e) {
      console.log(JSON.stringify({ at: new Date().toISOString(), error: 'E_LOAD', message: String(e && e.message) }));
      return Response.json({ ok: false, errors: [{ code: 'E_STARTING', message: 'The runner could not load its code. Try again shortly.' }] }, { status: 503 });
    }
    return app.fetch(request);
  },
};
