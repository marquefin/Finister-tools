// Stores the packed runner (dist/parts) in the runner_bundle table, then prints the hash to put in
// RUNNER_BUNDLE_SHA256 when deploying dist/loader.zip. Needs DATABASE_URL for the function's branch.
// Usage: DATABASE_URL=postgres://... node scripts/upload-parts.mjs
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const url = process.env.DATABASE_URL;
if (!url) { console.error('Set DATABASE_URL first.'); process.exit(1); }
const host = new URL(url).hostname.replace(/^[^.]+\./, 'api.');
async function sql(query, params = []) {
  const r = await fetch(`https://${host}/sql`, { method: 'POST', headers: { 'Neon-Connection-String': url, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, params }) });
  if (!r.ok) throw new Error('database answered ' + r.status + ': ' + (await r.text()).slice(0, 200));
  return (await r.json()).rows;
}

const m = JSON.parse(readFileSync('dist/parts/manifest.json', 'utf8'));
await sql('create table if not exists runner_bundle (sha256 text not null, part int not null, data text not null, created_at timestamptz not null default now(), primary key (sha256, part))');
for (const p of m.parts) {
  const data = readFileSync(`dist/parts/${String(p.part).padStart(2, '0')}.b64`, 'utf8');
  if (createHash('sha256').update(data).digest('hex') !== p.sha256) throw new Error('part ' + p.part + ' does not match its manifest');
  const [row] = await sql("insert into runner_bundle (sha256, part, data) values ($1, $2, $3) on conflict (sha256, part) do update set data = excluded.data returning encode(sha256(convert_to(data, 'UTF8')), 'hex') as sha", [m.sha256, p.part, data]);
  if (row.sha !== p.sha256) throw new Error('part ' + p.part + ' was stored wrong');
  console.log('part', p.part, 'stored');
}
console.log('RUNNER_BUNDLE_SHA256=' + m.sha256);
