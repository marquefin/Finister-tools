#!/usr/bin/env node
// Adds (or refreshes) the "What can <page> do for you?" menu on each Finister page.
// Usage: node scripts/capabilities/apply.mjs <gh-pages checkout> [--check]
// Idempotent: everything it writes sits between fgt-capabilities markers and is replaced on each run.
// Run scripts/site-csp/csp-meta.bundle.mjs afterwards so each page's security header lists the new files.
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PAGES } from './pages.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = process.argv[2];
const check = process.argv.includes('--check');
if (!root) { console.error('usage: apply.mjs <site dir> [--check]'); process.exit(2); }

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const attr = (k, v) => (v ? ` data-${k}="${esc(v)}"` : '');
const S = '<!-- fgt-capabilities:start -->', E = '<!-- fgt-capabilities:end -->';
const CS = '<!-- fgt-capabilities-css -->', JS = '<!-- fgt-capabilities-js -->', SK = '<!-- fgt-skin-css -->';

function menu(p) {
  const chips = [{ id: 'all', label: 'Everything' }, ...p.goals]
    .map(g => `<button type="button" class="fgt-cap-chip" data-goal="${esc(g.id)}" aria-pressed="${g.id === 'all'}">${esc(g.label)}</button>`).join('');
  const items = p.items.map(i => {
    const o = i.open || {};
    return `<details class="fgt-cap-item" id="cap-${esc(i.id)}" data-goals="${esc(i.goals.join(' '))}"${attr('click', o.click)}${attr('scroll', o.scroll)}${attr('focus', o.focus)}${attr('expand', o.expand)}${attr('sample', i.sample)}>
<summary><span class="fgt-cap-title">${esc(i.title)}</span><span class="fgt-cap-you">${esc(i.youCan)}</span></summary>
<div class="fgt-cap-body">
<h3>What you'll get</h3><ul>${i.get.map(g => `<li>${esc(g)}</li>`).join('')}</ul>
<h3>How</h3><ol>${i.steps.map(g => `<li>${esc(g)}</li>`).join('')}</ol>
<p class="fgt-cap-limit"><strong>Good to know:</strong> ${esc(i.limits)}</p>
<div class="fgt-cap-actions" hidden><button type="button" class="fgt-cap-go">Open this tool</button>${i.sample ? '<button type="button" class="fgt-cap-try">Try a sample</button>' : ''}</div>
</div>
</details>`;
  }).join('\n');
  const related = p.related && p.related.length
    ? `<div class="fgt-cap-related"><strong>Other Finister safety tools:</strong><ul>${p.related.map(r => `<li><a href="${esc(r.href)}">${esc(r.label)}</a>: ${esc(r.text)}</li>`).join('')}</ul></div>` : '';
  return `${S}
<section class="fgt-cap" id="fgt-capabilities" aria-labelledby="fgt-cap-h">
<p class="fgt-cap-kicker">Finister · What you can do here</p>
<h2 id="fgt-cap-h">What can ${esc(p.name)} do for you?</h2>
<p class="fgt-cap-intro">${esc(p.intro)}</p>
<div class="fgt-cap-controls" hidden>
<div class="fgt-cap-chips" role="group" aria-label="Show by goal">${chips}</div>
<label class="fgt-cap-search"><span class="fgt-cap-search-label">Search</span><input type="search" placeholder="e.g. password, git, DNS" aria-label="Search what this page can do"></label>
<p class="fgt-cap-count" aria-live="polite"></p>
</div>
<div class="fgt-cap-list">
${items}
<p class="fgt-cap-empty" hidden>Nothing matches. Try another word or press Everything.</p>
</div>
<p class="fgt-cap-note">${esc(p.note)}</p>
${related}
</section>
${E}`;
}

function strip(html) {
  const cut = (h, a, b) => { const i = h.indexOf(a); if (i < 0) return h; const j = h.indexOf(b, i); return j < 0 ? h : h.slice(0, i) + h.slice(j + b.length); };
  html = cut(html, '\n' + S, E);
  html = html.replace(new RegExp(`${CS}<link[^>]*>\\n`), '').replace(new RegExp(`${JS}<script[^>]*></script>\\n`), '').replace(new RegExp(`${SK}<link[^>]*>\\n`), '');
  return html;
}

let bad = 0;
const skinV = createHash('sha256').update(readFileSync(join(here, 'finister-skin.css'))).digest('hex').slice(0, 10);
if (!check) {
  mkdirSync(join(root, 'shield'), { recursive: true });
  copyFileSync(join(here, 'capabilities.css'), join(root, 'shield/capabilities.css'));
  copyFileSync(join(here, 'capabilities.js'), join(root, 'shield/capabilities.js'));
  copyFileSync(join(here, 'finister-skin.css'), join(root, 'shield/finister-skin.css'));
}
for (const p of PAGES) {
  const file = join(root, p.file);
  if (!existsSync(file)) { console.error('missing', p.file); bad++; continue; }
  const orig = readFileSync(file, 'utf8');
  let html = strip(orig);
  const rel = relative(dirname(file), join(root, 'shield')).split('\\').join('/');
  const hi = html.indexOf('</header>');
  if (hi < 0) { console.error('no </header> in', p.file); bad++; continue; }
  const at = hi + '</header>'.length;
  html = html.slice(0, at) + '\n' + menu(p) + html.slice(at);
  const head = html.indexOf('</head>');
  html = html.slice(0, head) + `${CS}<link rel="stylesheet" href="${rel}/capabilities.css">\n${SK}<link rel="stylesheet" href="${rel}/finister-skin.css?v=${skinV}">\n` + html.slice(head);
  const body = html.lastIndexOf('</body>');
  html = html.slice(0, body) + `${JS}<script src="${rel}/capabilities.js" defer></script>\n` + html.slice(body);
  if (check) { if (html !== orig) { console.error('out of date:', p.file); bad++; } }
  else if (html !== orig) { writeFileSync(file, html); console.log('updated', p.file); }
  else console.log('unchanged', p.file);
}
process.exit(bad ? 1 : 0);
