// Brings link-ready pages into the runner.
//   node scripts/sync.mjs [--push] <page.html | folder> ...
// For each page: packs its scripts and manifest into pages/<page id>.json, runs every example in the page's own
// manifest through that code, and keeps the page only if all of them pass. With --push it commits and pushes
// the packed pages and pages/index.json. The runner's hourly tick pins every page that index lists to main's
// commit and the file's SHA-256, tests every tool against the examples in finister_tools and records the
// result in runner_status. To make it live at once instead, run the dist/sync.sql this also writes.
// Finister Global Trust, founder Marque Treyvaughn Finister.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { packPage, loadPage } = require('../src/page-host.cjs');
const { DOMParser } = require('@xmldom/xmldom');

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
const push = args.includes('--push');
const inputs = args.filter(a => a !== '--push');
if (!inputs.length) { console.error('usage: node scripts/sync.mjs [--push] <page.html | folder> ...'); process.exit(2); }
const files = inputs.flatMap(a => fs.statSync(a).isDirectory() ? fs.readdirSync(a).filter(f => f.endsWith('.html')).sort().map(f => path.join(a, f)) : [a]);
const canon = (x) => JSON.stringify(JSON.parse(JSON.stringify(x === undefined ? null : x)));
const pageId = (url) => { const m = /^https:\/\/claude\.ai\/artifact\/([A-Za-z0-9_-]{6,64})$/.exec(url || ''); return m && m[1]; };

const kept = [];
for (const f of files) {
  const html = fs.readFileSync(f, 'utf8');
  if (!html.includes('id="finister-tools-manifest"')) { console.log('skip (not link-ready):', path.basename(f)); continue; }
  let packed;
  try { packed = packPage(html, null); } catch (e) { console.log('skip:', path.basename(f), e.message); continue; }
  // A manifest that does not give its own page address takes it from the file name (<artifact id>.html).
  const fromName = /^([A-Za-z0-9_-]{6,64})\.html?$/.exec(path.basename(f));
  if (!packed.manifest.page && fromName) { packed.manifest.page = 'https://claude.ai/artifact/' + fromName[1]; packed.page = packed.manifest.page; console.log('page address from the file name:', packed.page); }
  const id = pageId(packed.manifest.page);
  if (!id) { console.log('skip (manifest has no claude.ai/artifact page address):', path.basename(f)); continue; }
  packed.slug = id;
  // The examples run first against the stand-in document. A page whose tools read what the page shows only
  // passes against its own markup; it is then packed with that markup.
  const check = async (markup) => {
    const { tools, errors } = loadPage(packed.scripts, { name: id, globals: { DOMParser }, markup });
    const fails = [];
    for (const t of packed.manifest.tools) {
      const ex = t.example || (Array.isArray(t.examples) ? t.examples[0] : null);
      try {
        if (!ex || !('input' in ex)) { fails.push(t.id + ': no example'); continue; }
        if (!tools[t.id]) { fails.push(t.id + ': no code'); continue; }
        for (let k = 0; k < 2; k++) {   // twice, as the runner team runs it
          let r = tools[t.id].run(structuredClone(ex.input));
          if (r && r.then) r = await r;
          if (canon(r) !== canon(ex.output)) { fails.push(t.id + ': answer differs from the example' + (k ? ' on the second run' : '')); break; }
        }
      } catch (e) { fails.push(t.id + ': ' + e.message); }
    }
    return { fails, errors };
  };
  let { fails, errors } = await check(undefined);
  if (fails.length) {
    const withMarkup = packPage(html, id, { markup: true });
    const second = await check(withMarkup.markup);
    if (!second.fails.length) { withMarkup.manifest = packed.manifest; withMarkup.page = packed.page; packed = withMarkup; fails = []; errors = second.errors; console.log('packed with its markup:', id); }
  }
  const label = `${packed.manifest.set} ${packed.manifest.setName} (${id})`;
  if (fails.length) { console.log('NOT ADDED', label, '\n  ' + fails.join('\n  '), errors.length ? '\n  script errors: ' + JSON.stringify(errors) : ''); continue; }
  const rel = `pages/${id}.json`;
  const text = JSON.stringify(packed);
  fs.mkdirSync(path.join(root, 'pages'), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
  kept.push({ page_url: packed.manifest.page, path: rel, sha256: createHash('sha256').update(text).digest('hex'), tools: packed.manifest.tools.length });
  console.log('ok', label, packed.manifest.tools.length, 'tools');
}
// pages/index.json lists every packed page; the runner's hourly tick pins whatever main lists.
const pdir = path.join(root, 'pages');
const index = fs.readdirSync(pdir).filter(f => f.endsWith('.json') && f !== 'index.json').sort().map(f => {
  const text = fs.readFileSync(path.join(pdir, f), 'utf8'); const p = JSON.parse(text);
  return { page_url: p.manifest.page, path: 'pages/' + f, sha256: createHash('sha256').update(text).digest('hex'), set: p.manifest.set, setName: p.manifest.setName, tools: p.manifest.tools.length };
});
fs.writeFileSync(path.join(pdir, 'index.json'), JSON.stringify(index, null, 1) + '\n');
console.log(`${kept.length} of ${files.length} pages packed, ${kept.reduce((a, k) => a + k.tools, 0)} tools`);
if (!push || !kept.length) process.exit(0);

const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
git('add', ...kept.map(k => k.path), 'pages/index.json');
if (git('diff', '--cached', '--name-only')) {
  git('commit', '-q', '-m', `Pages for the runner: ${kept.length} page(s), ${kept.reduce((a, k) => a + k.tools, 0)} tools\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`);
}
git('push', '-q', 'origin', 'HEAD:main');
const commit = git('rev-parse', 'HEAD');
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const sql = `insert into public.runner_pages (page_url, path, sha256, commit) values\n${kept.map(k => `(${q(k.page_url)}, ${q(k.path)}, ${q(k.sha256)}, ${q(commit)})`).join(',\n')}\non conflict (page_url) do update set path = excluded.path, sha256 = excluded.sha256, commit = excluded.commit, pinned_at = now()\nwhere (runner_pages.sha256, runner_pages.path) is distinct from (excluded.sha256, excluded.path);\n`;
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist/sync.sql'), sql);
console.log('pushed', commit, '\nrun dist/sync.sql on the runner branch');
