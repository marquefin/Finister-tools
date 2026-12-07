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

// What the page's own running code does: eval-like calls, network calls, workers, runtime handler injection.
function codeTraits(src, module) {
  const t = { evalish: false, network: false, worker: false, wasm: false, injectsInline: false };
  if (/\son[a-z]+\s*=\s*\\?["'`$]|setAttribute\(\s*["'`]on[a-z]+|<script[\s>]|javascript:/i.test(src)) t.injectsInline = true;
  let ast;
  try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'script', allowHashBang: true, allowReturnOutsideFunction: true }); }
  catch { return { ...t, evalish: /\beval\s*\(|new\s+Function\s*\(/.test(src), network: /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource/.test(src), worker: /new\s+(Shared)?Worker\s*\(/.test(src), wasm: /WebAssembly\./.test(src), unparsed: true }; }
  const name = (n) => n && (n.type === 'Identifier' ? n.name : n.type === 'MemberExpression' && !n.computed ? n.property.name : null);
  walk.full(ast, (n) => {
    if (n.type === 'CallExpression') {
      const c = name(n.callee);
      if (c === 'eval' || (c === 'Function' && n.callee.type === 'Identifier')) t.evalish = true;
      if ((c === 'setTimeout' || c === 'setInterval') && n.arguments[0] && (n.arguments[0].type === 'Literal' || n.arguments[0].type === 'TemplateLiteral')) t.evalish = true;
      if (c === 'fetch' || c === 'sendBeacon') t.network = true;
      if (n.callee.type === 'Import') t.network = true;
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
  let jsUrls = false; let hasBase = false;
  const hostOf = (u) => { try { const x = new URL(u, 'https://marquefin.github.io' + BASE); return x.origin === 'https://marquefin.github.io' ? null : x.origin; } catch { return null; } };
  for (const el of all) {
    if (!el.tagName) continue;
    if (el.tagName === 'script' && attr(el, MARK) == null) {
      const type = (attr(el, 'type') || '').trim().toLowerCase();
      if (!EXEC_TYPES.has(type)) continue;
      const src = attr(el, 'src');
      if (src != null) { const h = hostOf(src); if (h) scriptHosts.add(h); continue; }
      const code = textOf(el);
      hashes.add(sha(code));
      const t = codeTraits(code, type === 'module');
      for (const k of Object.keys(traits)) traits[k] = traits[k] || t[k];
    }
    for (const a of el.attrs || []) {
      if (/^on[a-z]+$/.test(a.name)) handlerHashes.add(sha(a.value));
      if ((a.name === 'href' || a.name === 'src' || a.name === 'action' || a.name === 'formaction') && /^\s*javascript:/i.test(a.value)) jsUrls = true;
    }
    if (el.tagName === 'link' && /stylesheet/i.test(attr(el, 'rel') || '')) { const h = hostOf(attr(el, 'href') || ''); if (h) styleHosts.add(h); }
    if (el.tagName === 'iframe' && attr(el, 'src')) { const h = hostOf(attr(el, 'src')); if (h) frameHosts.add(h); }
    if (el.tagName === 'form' && attr(el, 'action')) { const h = hostOf(attr(el, 'action')); if (h) formTargets.add(h); }
    if (el.tagName === 'base') hasBase = true;
  }
  // Inline styles and <style> blocks stay allowed: they cannot run code.
  const inlineFallback = traits.injectsInline || jsUrls;
  const script = ["'self'", ...scriptHosts];
  if (inlineFallback) script.push("'unsafe-inline'");
  else { script.push(...hashes); if (handlerHashes.size) script.push("'unsafe-hashes'", ...handlerHashes); }
  if (traits.evalish) script.push("'unsafe-eval'");
  else if (traits.wasm) script.push("'wasm-unsafe-eval'");
  const usesFonts = styleHosts.has('https://fonts.googleapis.com');
  const dirs = [
    "default-src 'self'",
    'script-src ' + script.join(' '),
    "style-src 'self' 'unsafe-inline'" + [...styleHosts].map((h) => ' ' + h).join(''),
    "font-src 'self' data:" + (usesFonts ? ' https://fonts.gstatic.com' : ''),
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob:",
    "connect-src 'self' " + REPORT_TO + (traits.network ? ' https:' : ''),
    "worker-src 'self' blob:",
    'frame-src ' + (frameHosts.size ? [...frameHosts].join(' ') : "'self'"),
    "object-src 'none'",
    hasBase ? "base-uri 'self'" : "base-uri 'none'",
    "form-action 'self'" + [...formTargets].map((h) => ' ' + h).join(''),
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
  const ref = HAS_REFERRER.test(clean) ? '' : `\n<meta ${MARK} name="referrer" content="strict-origin-when-cross-origin">`;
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
