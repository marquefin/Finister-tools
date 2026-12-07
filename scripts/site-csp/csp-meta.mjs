#!/usr/bin/env node
// Finister site CSP: gives every page of the GitHub Pages site a Content-Security-Policy <meta> tag
// built from that page's own code, plus a tiny reporter that tells Finister Guard when the policy
// blocks something. GitHub Pages cannot send response headers, so the policy has to live in each page.
//
//   node csp-meta.mjs <site folder> [--check]
//
// Per page: every inline <script> that runs gets its own sha256 hash; inline on* handlers get hashes
// with 'unsafe-hashes'. A page that writes handlers or scripts into the page at run time cannot be
// covered by hashes, so it falls back to 'unsafe-inline' for scripts (it still gets every other limit).
// Pages that already carry their own CSP <meta> are left alone. Re-running replaces the tag it added.
// --check changes nothing and exits 1 if any page is missing or has a stale policy.
// Finister Global Trust, founder Marque Treyvaughn Finister.
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';

const REPORT_TO = 'https://br-sweet-glade-bdk1d7x0-guard.compute.c-8.us-east-2.aws.neon.tech';
const BASE = '/Finister-tools/';
const MARK = 'data-finister-csp';
const EXEC_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'module', 'text/ecmascript', 'application/ecmascript']);

const sha = (s) => "'sha256-" + createHash('sha256').update(s, 'utf8').digest('base64') + "'";
function* nodes(n) { yield n; for (const c of n.childNodes || []) yield* nodes(c); if (n.content) yield* nodes(n.content); }
const attr = (el, name) => { const a = (el.attrs || []).find((x) => x.name === name); return a ? a.value : null; };
const textOf = (el) => (el.childNodes || []).filter((c) => c.nodeName === '#text').map((c) => c.value).join('');

// Event-handler attribute names a browser runs (onclick=, oninput=, ...). Prose such as "one = 2" is not one.
const EVENT_RE = /^on(click|dblclick|auxclick|contextmenu|input|change|submit|reset|invalid|load|error|abort|key[a-z]+|focus[a-z]*|blur|mouse[a-z]+|pointer[a-z]+|touch[a-z]+|drag[a-z]*|drop|scroll[a-z]*|resize|wheel|copy|cut|paste|select[a-z]*|animation[a-z]+|transition[a-z]+|toggle|beforeinput|beforeunload|unload|hashchange|popstate|message|play[a-z]*|pause|ended|timeupdate|volumechange|canplay[a-z]*|seek[a-z]+|show|close|cancel|search)$/i;
const HTML_SINKS = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'write', 'writeln', 'createContextualFragment', 'setHTMLUnsafe', 'parseHTMLUnsafe']);
const SCRIPT_SINKS = new Set(['write', 'writeln', 'createContextualFragment', 'setHTMLUnsafe', 'parseHTMLUnsafe']);

// Handlers written inside one string piece: onclick="copy(this)" is static and can be hashed;
// onclick="run('${id}')" or one split across strings is dynamic and cannot.
function handlersIn(str, out) {
  const re = /\s(on[a-z]+)\s*=\s*(["'])/gi; let m;
  while ((m = re.exec(str))) {
    if (!EVENT_RE.test(m[1])) continue;
    const end = str.indexOf(m[2], re.lastIndex);
    if (end < 0) { out.dynamic = true; continue; }
    const v = str.slice(re.lastIndex, end);
    if (/[&]/.test(v)) out.dynamic = true; else out.static.add(v);
  }
}

// What the page's own running code does: eval-like calls, network calls, workers, and whether it writes
// handlers, javascript: links or running scripts into the page at run time (judged from the strings it
// builds and the HTML sinks it uses, not from prose or code that merely looks similar).
function codeTraits(src, module) {
  const t = { evalish: false, network: false, worker: false, wasm: false, injectsInline: false, injected: new Set() };
  let ast;
  try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'script', allowHashBang: true, allowReturnOutsideFunction: true }); }
  catch {
    // Unreadable code: assume the worst.
    t.injectsInline = /\son[a-z]+\s*=\s*\\?["'`$]|setAttribute\(\s*["'`]on[a-z]+|<script[\s>]|javascript:/i.test(src);
    return { ...t, evalish: /\beval\s*\(|new\s+Function\s*\(/.test(src), network: /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource/.test(src), worker: /new\s+(Shared)?Worker\s*\(/.test(src), wasm: /WebAssembly\./.test(src), unparsed: true };
  }
  const name = (n) => n && (n.type === 'Identifier' ? n.name : n.type === 'MemberExpression' && !n.computed ? n.property.name : null);
  const strs = []; let htmlSink = false; let scriptSink = false; let jsAssign = false; const h = { static: new Set(), dynamic: false }; let unknownAttr = false; let eventKey = false; let computedKey = false;
  const lit = (n) => (n && n.type === 'Literal' && typeof n.value === 'string' ? n.value : null);
  walk.full(ast, (n) => {
    if (n.type === 'Literal' && typeof n.value === 'string') strs.push(n.value);
    if (n.type === 'TemplateElement') strs.push(n.value.cooked == null ? n.value.raw : n.value.cooked);
    if (n.type === 'MemberExpression') {
      const p = name(n);
      // write/writeln only count on document (a stream writer's w.write(bytes) is not an HTML sink).
      const docOnly = p === 'write' || p === 'writeln';
      const onDoc = n.object.type === 'Identifier' ? n.object.name === 'document' : name(n.object) === 'document';
      if (HTML_SINKS.has(p) && (!docOnly || onDoc)) { htmlSink = true; if (SCRIPT_SINKS.has(p)) scriptSink = true; }
    }
    if (n.type === 'Property') {
      if (n.computed && !lit(n.key)) computedKey = true;
      const k = n.computed ? lit(n.key) : n.key.type === 'Identifier' ? n.key.name : lit(n.key);
      if (k && EVENT_RE.test(k)) eventKey = true;
    }
    if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' && /^(href|src|action|formAction)$/.test(name(n.left) || '') && /^\s*javascript:/i.test(lit(n.right) || '')) jsAssign = true;
    if (n.type === 'CallExpression') {
      const c = name(n.callee);
      if (c === 'eval' || (c === 'Function' && n.callee.type === 'Identifier')) t.evalish = true;
      if ((c === 'setTimeout' || c === 'setInterval') && n.arguments[0] && (n.arguments[0].type === 'Literal' || n.arguments[0].type === 'TemplateLiteral')) t.evalish = true;
      if (c === 'fetch' || c === 'sendBeacon') t.network = true;
      if (n.callee.type === 'Import') t.network = true;
      if (c === 'setAttribute' || c === 'setAttributeNS') {
        const an = lit(n.arguments[c === 'setAttribute' ? 0 : 1]); const av = n.arguments[c === 'setAttribute' ? 1 : 2];
        if (an == null) unknownAttr = true; // attribute name comes from a variable, judged below
        else if (EVENT_RE.test(an)) { if (lit(av) != null) h.static.add(lit(av)); else h.dynamic = true; }
        else if (/^(href|src|action|formaction)$/i.test(an) && /^\s*javascript:/i.test(lit(av) || '')) jsAssign = true;
      }
    }
    if (n.type === 'ImportExpression') t.network = true;
    if (n.type === 'NewExpression') {
      const c = name(n.callee);
      if (c === 'Function') t.evalish = true;
      if (c === 'XMLHttpRequest' || c === 'WebSocket' || c === 'EventSource') t.network = true;
      if (c === 'Worker' || c === 'SharedWorker') t.worker = true;
    }
    if (n.type === 'MemberExpression' && n.object.type === 'Identifier' && n.object.name === 'WebAssembly') t.wasm = true;
  });
  // A helper like el(tag, {class: 'x'}) sets attribute names from object keys. It can only add a handler
  // if some object in the code has an on* key, or a key built at run time.
  if (unknownAttr && (eventKey || computedKey)) h.dynamic = true;
  if (htmlSink) {
    for (const s of strs) {
      handlersIn(s, h);
      if (/(?:href|src|action|formaction)\s*=\s*["']?\s*javascript:/i.test(s)) jsAssign = true;
      if (scriptSink && /<script[\s>]/i.test(s)) h.dynamic = true;
    }
  }
  if (h.dynamic || jsAssign) t.injectsInline = true; else t.injected = h.static;
  return t;
}

export function policyFor(html) {
  const doc = parse(html);
  const all = [...nodes(doc)];
  const head = all.find((n) => n.nodeName === 'head');
  const existing = all.filter((n) => n.nodeName === 'meta' && (attr(n, 'http-equiv') || '').toLowerCase() === 'content-security-policy');
  const ours = existing.filter((n) => attr(n, MARK) != null);
  if (existing.length > ours.length) return { skip: 'the page already has its own Content-Security-Policy' };

  const hashes = new Set(); const handlerHashes = new Set(); const scriptHosts = new Set(); const styleHosts = new Set();
  const frameHosts = new Set(); const formTargets = new Set(); let traits = { evalish: false, network: false, worker: false, wasm: false, injectsInline: false };
  let ownCode = ''; let externalScripts = false; let hasManifest = false; let usesForms = false;
  let jsUrls = false; let hasBase = false;
  const hostOf = (u) => { try { const x = new URL(u, 'https://marquefin.github.io' + BASE); return x.origin === 'https://marquefin.github.io' ? null : x.origin; } catch { return null; } };
  for (const el of all) {
    if (!el.tagName) continue;
    if (el.tagName === 'script' && attr(el, MARK) == null) {
      const type = (attr(el, 'type') || '').trim().toLowerCase();
      if (!EXEC_TYPES.has(type)) continue;
      const src = attr(el, 'src');
      if (src != null) { const h = hostOf(src); if (h) scriptHosts.add(h); externalScripts = true; continue; }
      const code = textOf(el);
      hashes.add(sha(code)); ownCode += '\n' + code;
      const t = codeTraits(code, type === 'module');
      for (const k of Object.keys(traits)) if (k !== 'injected') traits[k] = traits[k] || t[k];
      for (const v of t.injected || []) handlerHashes.add(sha(v));
    }
    for (const a of el.attrs || []) {
      if (/^on[a-z]+$/.test(a.name)) handlerHashes.add(sha(a.value));
      if ((a.name === 'href' || a.name === 'src' || a.name === 'action' || a.name === 'formaction') && /^\s*javascript:/i.test(a.value)) jsUrls = true;
    }
    if (el.tagName === 'link' && /stylesheet/i.test(attr(el, 'rel') || '')) { const h = hostOf(attr(el, 'href') || ''); if (h) styleHosts.add(h); }
    if (el.tagName === 'iframe' && attr(el, 'src')) { const h = hostOf(attr(el, 'src')); if (h) frameHosts.add(h); }
    if (el.tagName === 'form' && attr(el, 'action')) { const h = hostOf(attr(el, 'action')); if (h) formTargets.add(h); }
    if (el.tagName === 'base') hasBase = true;
    if (el.tagName === 'form') usesForms = true;
    if (el.tagName === 'link' && /manifest/i.test(attr(el, 'rel') || '')) hasManifest = true;
  }
  // Inline styles and <style> blocks stay allowed: they cannot run code.
  const inlineFallback = traits.injectsInline || jsUrls;
  const script = ["'self'", ...scriptHosts];
  if (inlineFallback) script.push("'unsafe-inline'");
  else { script.push(...hashes); if (handlerHashes.size) script.push("'unsafe-hashes'", ...handlerHashes); }
  if (traits.evalish) script.push("'unsafe-eval'");
  else if (traits.wasm) script.push("'wasm-unsafe-eval'");
  const usesFonts = styleHosts.has('https://fonts.googleapis.com');
  // Shut every kind of load the page never makes. A page that loads its own .js files is not read
  // here, so it keeps the wider settings.
  const pageText = html.replace(/<script\b[^>]*\bdata-finister-csp[^>]*><\/script>/gi, '');
  const sure = !externalScripts;
  const usesFrames = !sure || frameHosts.size > 0 || /<(i?frame|object|embed)\b|createElement\(\s*["'`](i?frame|object|embed)/i.test(pageText);
  const usesMedia = !sure || /<(audio|video|source|track)\b|new\s+Audio\s*\(|createElement\(\s*["'`](audio|video)/i.test(pageText);
  const usesWorkers = !sure || traits.worker || /Worker\s*\(|serviceWorker|worklet/i.test(ownCode);
  const remoteImages = !sure || /new\s+Image\s*\(|createElement\(\s*["'`]img|<img\b|\.src\s*=(?!=)|url\(\s*["'`]?https?:/i.test(ownCode)
    || /<img\b[^>]*\bsrc\s*=\s*["']?https?:|url\(\s*["']?https?:/i.test(pageText.replace(/<script[\s\S]*?<\/script>/gi, ''));
  const formsUsed = !sure || usesForms || /<form\b|createElement\(\s*["'`]form|\.submit\s*\(|requestSubmit/i.test(ownCode);
  // Handlers get their own rule where browsers support it: none at all when the page has none.
  const attrRule = inlineFallback ? null : handlerHashes.size ? "script-src-attr 'unsafe-hashes' " + [...handlerHashes].join(' ') : "script-src-attr 'none'";
  const dirs = [
    "default-src 'none'",
    'script-src ' + script.join(' '),
    ...(attrRule ? [attrRule] : []),
    "style-src 'self' 'unsafe-inline'" + [...styleHosts].map((h) => ' ' + h).join(''),
    "font-src 'self' data:" + (usesFonts ? ' https://fonts.gstatic.com' : ''),
    "img-src 'self' data: blob:" + (remoteImages ? ' https:' : ''),
    'media-src ' + (usesMedia ? "'self' data: blob:" : "'none'"),
    "connect-src 'self' " + REPORT_TO + (traits.network ? ' https:' : ''),
    'worker-src ' + (usesWorkers ? "'self' blob:" : "'none'"),
    'frame-src ' + (usesFrames ? (frameHosts.size ? "'self' " + [...frameHosts].join(' ') : "'self'") : "'none'"),
    'manifest-src ' + (hasManifest ? "'self'" : "'none'"),
    "object-src 'none'",
    hasBase ? "base-uri 'self'" : "base-uri 'none'",
    'form-action ' + (formsUsed ? "'self'" + [...formTargets].map((h) => ' ' + h).join('') : "'none'"),
    'upgrade-insecure-requests',
  ];
  return { policy: dirs.join('; '), head: !!head, inlineFallback, traits, hashes: hashes.size, handlers: handlerHashes.size };
}

const TAG_RE = new RegExp(`\\s*<meta ${MARK}[^>]*>(?:\\s*<meta ${MARK}[^>]*>)?\\s*<script ${MARK}[^>]*></script>`, 'g');
const HAS_REFERRER = /<meta[^>]+name=["']?referrer["']?/i;
export function apply(html) {
  const clean = html.replace(TAG_RE, '');
  const p = policyFor(clean);
  if (p.skip) return { html, skipped: p.skip };
  const attrEsc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  // A referrer policy can also go in a meta tag; add one unless the page has its own.
  const ref = HAS_REFERRER.test(clean) ? '' : `\n<meta ${MARK} name="referrer" content="same-origin">`;
  const tags = `\n<meta ${MARK} http-equiv="Content-Security-Policy" content="${attrEsc(p.policy)}">${ref}\n<script ${MARK} src="${BASE}csp-report.js"></script>`;
  // Right after <meta charset> when present (it must stay first), else right after <head>.
  let out;
  const cs = clean.match(/<meta\s+charset\s*=\s*["']?[\w-]+["']?\s*\/?>/i);
  if (cs && cs.index < 2048) out = clean.slice(0, cs.index + cs[0].length) + tags + clean.slice(cs.index + cs[0].length);
  else {
    const h = clean.match(/<head\b[^>]*>/i);
    if (!h) return { html, skipped: 'no <head> to put the policy in' };
    out = clean.slice(0, h.index + h[0].length) + tags + clean.slice(h.index + h[0].length);
  }
  // Adding the tags must not change what the page runs: recheck from the new text.
  const again = policyFor(out.replace(TAG_RE, ''));
  if (again.policy !== p.policy) throw new Error('policy changed after insertion');
  return { html: out, policy: p.policy, inlineFallback: p.inlineFallback, traits: p.traits };
}

function* htmlFiles(dir) {
  for (const e of readdirSync(dir)) {
    if (e === '.git' || e === 'node_modules') continue;
    const p = join(dir, e); const s = statSync(p);
    if (s.isDirectory()) yield* htmlFiles(p); else if (/\.html?$/i.test(e)) yield p;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2]; const check = process.argv.includes('--check');
  if (!dir) { console.error('usage: node csp-meta.mjs <site folder> [--check]'); process.exit(2); }
  const report = { pages: 0, changed: 0, skipped: [], fallback: [], eval: [], stale: [] };
  for (const f of htmlFiles(dir)) {
    report.pages++;
    const html = readFileSync(f, 'utf8');
    const r = apply(html);
    const rel = relative(dir, f);
    if (r.skipped) { report.skipped.push(`${rel}: ${r.skipped}`); continue; }
    if (r.inlineFallback) report.fallback.push(rel);
    if (r.traits.evalish) report.eval.push(rel);
    if (r.html !== html) { report.changed++; if (check) report.stale.push(rel); else writeFileSync(f, r.html); }
  }
  console.log(JSON.stringify(report, null, 1));
  if (check && report.stale.length) process.exit(1);
}
