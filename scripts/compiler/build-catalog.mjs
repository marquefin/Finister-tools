#!/usr/bin/env node
// Builds the Calculator Compiler's catalog (compiler/catalog.json) and its pinned page copies (compiler/p/)
// on a gh-pages checkout, from the runner's packed pages (pages/*.json) and the agent lists (agents/*.json).
// Usage: node scripts/compiler/build-catalog.mjs <gh-pages checkout> [--status <file>] [--check]
// See README.md beside this file. Run it after a new set is published, then run scripts/site-csp/csp-meta.bundle.mjs.
// Finister Global Trust, founder Marque Treyvaughn Finister.
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
const statusFile = opt('--status');
const pagesDir = opt('--pages') || join(repo, 'pages');
const agentsDir = opt('--agents') || join(repo, 'agents');
const check = args.includes('--check');
const site = args.find(a => !a.startsWith('--'));
if (!site) { console.error('usage: build-catalog.mjs <gh-pages checkout> [--status <file>] [--check]'); process.exit(2); }
const out = join(site, 'compiler');
for (const f of ['index.html', 'frame.html']) if (!existsSync(join(out, f))) { console.error('not a gh-pages checkout with the compiler:', join(out, f), 'is missing'); process.exit(2); }

const readJson = f => JSON.parse(readFileSync(f, 'utf8'));
const old = existsSync(join(out, 'catalog.json')) ? readJson(join(out, 'catalog.json')) : null;

// Runner status by tool id: 'passed' or 'failed'. A tool with no row in the runner's list is 'notlisted'.
// Without --status, tools keep the status the present catalog gives them and new tools count as not listed.
let status;
if (statusFile) {
  status = readJson(statusFile);
  if (!status || typeof status !== 'object' || Array.isArray(status) || !Object.keys(status).length) { console.error('the status file should be one JSON object: {"<tool id>": "passed", ...}'); process.exit(2); }
} else status = Object.fromEntries((old ? old.tools : []).filter(t => t.st !== 'notlisted').map(t => [t.i, t.st]));
const statusOf = id => Object.hasOwn(status, id) ? (status[id] === 'passed' ? 'passed' : 'failed') : 'notlisted';

// Agent tags: the agents a tool names in its own manifest, plus the agents whose list names the tool.
const agentsOf = new Map();
for (const f of readdirSync(agentsDir).filter(f => f.endsWith('.json')).sort()) {
  const a = readJson(join(agentsDir, f)), name = a.agent.replace(/^Finister /, '');
  for (const t of a.tools) agentsOf.set(t.id, [...(agentsOf.get(t.id) || []), name]);
}
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

const files = readdirSync(pagesDir).filter(f => f.endsWith('.json') && f !== 'index.json').sort();
const pages = [], tools = new Map(), copies = new Map();
let bytes = 0, bad = 0;
for (const f of files) {
  const text = readFileSync(join(pagesDir, f)), h = createHash('sha256').update(text).digest('hex');
  const packed = JSON.parse(text), m = packed.manifest, first = m.tools[0] || {};
  const p = pages.length;
  bytes += text.length;
  copies.set(f, text);
  pages.push({ f, h, u: m.page, s: m.set ?? null, sn: m.setName || first.setName || m.title || '', mk: typeof packed.markup === 'string' ? 1 : 0, n: m.tools.length });
  const slug = f.slice(0, 6).toLowerCase();
  for (const t of m.tools) {
    if (!t.id || !t.name || !t.version || !t.description || !Array.isArray(t.specs)) { console.error('incomplete manifest entry', t.id, 'in', f); bad++; continue; }
    // Two pages can carry the same id. The page the id is named after keeps it, otherwise the first page does.
    if (tools.has(t.id) && !t.id.split('.')[1].endsWith('-' + slug)) continue;
    const a = [...new Set([...(t.agents || []).map(cap), ...(agentsOf.get(t.id) || [])])].sort();
    tools.set(t.id, { i: t.id, n: t.name, v: t.version, s: t.set ?? m.set ?? null, sn: t.setName || m.setName || '', d: t.description, sp: t.specs, p, a, st: statusOf(t.id) });
  }
}
if (bad) process.exit(1);

const list = [...tools.values()], count = st => list.filter(t => t.st === st).length;
const data = { counts: { tools: list.length, pages: pages.length, passed: count('passed'), notlisted: count('notlisted'), dbRows: statusFile || !old ? Object.keys(status).length : old.counts.dbRows, built: new Date().toISOString() }, pages, tools: list };

// Sentences on the site that state the compiler's size: its own page, the home page's compiler box and llms.txt.
const mb = Math.round(bytes / 1e6), total = list.length.toLocaleString('en-US');
const texts = [
  ['compiler/index.html', /(a full run downloads about )\d+( MB)/, mb],
  ['index.html', /(<h2>Calculator Compiler<\/h2><p>Search )[\d,]+( of the calculators)/, total],
  ['llms.txt', /(\/compiler\/\): search )[\d,]+( of the calculators)/, total],
].map(([f, re, v]) => {
  const file = join(site, f), was = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (!re.test(was)) console.warn(`note: ${f} no longer has the sentence this updates, so check its compiler count by hand`);
  return { file, was, now: was.replace(re, (_, a, b) => a + v + b) };
}).filter(t => t.was !== t.now);

const same = c => JSON.stringify({ ...c, counts: { ...c.counts, built: 0 } });
const pdir = join(out, 'p');
mkdirSync(pdir, { recursive: true });
const have = readdirSync(pdir), stale = have.filter(f => !copies.has(f));
const write = [...copies].filter(([f, text]) => !existsSync(join(pdir, f)) || !readFileSync(join(pdir, f)).equals(text));
const changed = !old || same(old) !== same(data) || texts.length > 0 || stale.length > 0 || write.length > 0;

const was = new Set(old ? old.tools.map(t => t.i) : []);
const added = list.filter(t => !was.has(t.i)).length, dropped = [...was].filter(i => !tools.has(i));
console.log(`${list.length} calculators on ${pages.length} pages: ${data.counts.passed} pass on the runner, ${data.counts.notlisted} not in its list yet, ${count('failed')} failed. ${added} new, ${dropped.length} dropped. Page copies ${mb} MB.`);
if (dropped.length) console.log('dropped:', dropped.join(', '));
if (check) { if (changed) { console.error('the compiler is out of date'); process.exit(1); } console.log('the compiler is up to date'); process.exit(0); }
if (!changed) { console.log('unchanged'); process.exit(0); }
for (const [f, text] of write) writeFileSync(join(pdir, f), text);
for (const f of stale) unlinkSync(join(pdir, f));
for (const t of texts) writeFileSync(t.file, t.now);
writeFileSync(join(out, 'catalog.json'), JSON.stringify(data));
console.log(`wrote compiler/catalog.json (${Math.round(JSON.stringify(data).length / 1024)} KB), ${write.length} page copies, removed ${stale.length}`);
