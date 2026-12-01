// autoPin: pins move forward only. A stale answer from GitHub (main behind the newest pin) changes nothing.
import { neonSource } from '../src/neon-source.mjs';

const OLD = 'a'.repeat(40), NEW = 'b'.repeat(40);
let pinned = NEW, inserts = 0, fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } };
const json = (v) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });

globalThis.fetch = async (url, init) => {
  const { query } = JSON.parse(init.body);
  if (/order by pinned_at desc/.test(query)) return json({ rows: [{ j: JSON.stringify(pinned ? [pinned] : []) }] });
  if (/insert into public.runner_pages/.test(query)) { inserts++; return json({ rows: [{ page_url: 'x' }] }); }
  throw new Error('unexpected query');
};
const github = (head, status) => async (url) => {
  if (url.endsWith('/commits/main')) return json({ sha: head });
  if (url.includes('/compare/')) return json({ status });
  if (url.endsWith('/pages/index.json')) return json([{ page_url: 'https://claude.ai/artifact/AbCdEf123', path: 'pages/AbCdEf123.json', sha256: 'c'.repeat(64) }]);
  throw new Error('unexpected url ' + url);
};
const env = { DATABASE_URL: 'postgresql://u:p@ep-x.us-east-2.aws.neon.tech/db' };

let r = await neonSource(env, github(OLD, 'behind')).autoPin();
ok(r.stale === true && inserts === 0, 'stale main must not pin');
r = await neonSource(env, github(NEW, 'identical')).autoPin();
ok(!r.stale && inserts === 1, 'same commit still upserts changed pages');
r = await neonSource(env, github('d'.repeat(40), 'ahead')).autoPin();
ok(!r.stale && inserts === 2, 'newer main pins');
pinned = null;
r = await neonSource(env, github(OLD, 'behind')).autoPin();
ok(!r.stale && inserts === 3, 'first pin needs no compare');
console.log(`${4 - fails} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
