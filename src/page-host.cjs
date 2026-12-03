'use strict';
// Runs a link-ready Finister page's own scripts, without a browser, and returns its window.FinisterTools.
// Every page keeps its engine and its tool layer in plain <script> tags. Here each script runs, in page
// order, in a private JavaScript context (node:vm) shaped like a browser window, so the layer calls the
// very same engine functions the page uses. The page's screen code finds a stand-in document that
// accepts anything and draws nothing; its errors are caught and kept, never thrown. A page whose tools read
// what the page shows (a template in its markup, or blocks its engine drew) is packed with its markup instead,
// and runs against a real document built from that markup.
// Finister Global Trust, founder Marque Treyvaughn Finister.
const vm = require('node:vm');
const { webcrypto, createHash } = require('node:crypto');

// Classic scripts of a page, in order: no type (or a JavaScript type), no src. JSON and module scripts are left out.
function pageScripts(html) {
  const out = [];
  for (const m of String(html).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1];
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs);
    if (type && !/^(text|application)\/(javascript|ecmascript)$/i.test(type[1])) continue;
    const id = /\bid\s*=\s*["']?([^"'\s>]+)/i.exec(attrs);
    out.push({ id: id ? id[1] : null, code: m[2] });
  }
  return out;
}

function pageManifest(html) {
  const m = /<script\b[^>]*id=["']?finister-tools-manifest["']?[^>]*>([\s\S]*?)<\/script\s*>/i.exec(String(html));
  return m ? JSON.parse(m[1]) : null;
}

// A stand-in for any DOM object: every property is another stand-in, every call returns one,
// it is empty when iterated, '' or 0 when turned into a value, and never a promise.
function stub() {
  const store = Object.create(null);
  const fn = function () {};
  return new Proxy(fn, {
    get(t, p) {
      if (p in store) return store[p];
      if (p === Symbol.toPrimitive) return (hint) => (hint === 'number' ? 0 : '');
      if (p === Symbol.iterator) return function* () {};
      if (p === Symbol.toStringTag) return 'Object';
      if (p === 'then') return undefined;
      if (p === 'length' || p === 'childElementCount' || p === 'scrollHeight' || p === 'offsetWidth' || p === 'offsetHeight') return 0;
      if (p === 'toString' || p === 'valueOf') return () => '';
      if (p === 'children' || p === 'childNodes' || p === 'files') return [];
      if (p === 'checked' || p === 'disabled' || p === 'hidden') return false;
      if (typeof p === 'symbol') return undefined;
      return (store[p] = stub());
    },
    set(t, p, v) { store[p] = v; return true; },
    has(t, p) { return p in store; },
    apply() { return stub(); },
    construct() { return stub(); },
  });
}

class MemoryStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(String(k)) ? this.m.get(String(k)) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(String(k)); }
  clear() { this.m.clear(); }
}
class Quiet { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }

// A real document built from the page's own markup, for pages whose tools read what the page shows (a template
// kept in the markup, or blocks the engine drew). linkedom leaves a few form properties out; those are added here
// the way a browser has them: an option's value is its text when it has no value attribute, and a select's value
// and selectedIndex follow its selected option, and a box's value is kept apart from its default (its value
// attribute, or a text area's text), so defaultValue still reads what the page's markup holds.
let domLib = null;
function dom() {
  if (domLib) return domLib;
  const lib = require('linkedom');
  const { HTMLOptionElement: Opt, HTMLSelectElement: Sel, HTMLInputElement: Inp, HTMLTextAreaElement: Area } = lib.parseHTML('<p></p>');
  const V = Symbol('value');
  // A browser's classList is read by index (classList[0], Array.prototype.filter.call(classList, ...)); linkedom's is a Set.
  const TL = Object.getPrototypeOf(lib.parseHTML('<p class="a"></p>').document.querySelector('p').classList);
  for (let i = 0; i < 64; i++) if (!(i in TL)) Object.defineProperty(TL, i, { configurable: true, get() { return i < this.size ? [...this][i] : undefined; } });
  Object.defineProperty(Area.prototype, 'defaultValue', { configurable: true, get() { return this.textContent.replace(/^\r?\n/, ''); }, set(v) { this.textContent = String(v); } });
  Object.defineProperty(Area.prototype, 'value', { configurable: true, get() { return V in this ? this[V] : this.defaultValue; }, set(v) { this[V] = v == null ? '' : String(v); } });
  Object.defineProperty(Inp.prototype, 'defaultValue', { configurable: true, get() { return this.getAttribute('value') ?? ''; }, set(v) { this.setAttribute('value', String(v)); } });
  Object.defineProperty(Inp.prototype, 'value', { configurable: true,
    get() { if (V in this) return this[V]; const a = this.getAttribute('value'); return a ?? (/^(checkbox|radio)$/i.test(this.getAttribute('type') || '') ? 'on' : ''); },
    set(v) { this[V] = v == null ? '' : String(v); } });
  const opts = (s) => Array.prototype.slice.call(s.querySelectorAll('option'));
  Object.defineProperty(Opt.prototype, 'value', { configurable: true,
    get() { return this.hasAttribute('value') ? this.getAttribute('value') : this.textContent.replace(/\s+/g, ' ').trim(); },
    set(v) { this.setAttribute('value', String(v)); } });
  Object.defineProperty(Opt.prototype, 'selected', { configurable: true,
    get() { const s = this.closest('select'); return s ? opts(s)[s.selectedIndex] === this : this.hasAttribute('selected'); },
    set(v) { const s = this.closest('select'); if (v && s && !s.hasAttribute('multiple')) opts(s).forEach(o => o.removeAttribute('selected')); if (v) this.setAttribute('selected', ''); else this.removeAttribute('selected'); } });
  Object.defineProperty(Sel.prototype, 'options', { configurable: true, get() { return opts(this); } });
  Object.defineProperty(Sel.prototype, 'selectedIndex', { configurable: true,
    get() { const o = opts(this); const i = o.findIndex(x => x.hasAttribute('selected')); return i >= 0 ? i : (o.length && !this.hasAttribute('multiple') ? 0 : -1); },
    set(i) { opts(this).forEach((o, k) => { if (k === Number(i)) o.setAttribute('selected', ''); else o.removeAttribute('selected'); }); } });
  Object.defineProperty(Sel.prototype, 'value', { configurable: true,
    get() { const o = opts(this)[this.selectedIndex]; return o ? o.value : ''; },
    set(v) { this.selectedIndex = opts(this).findIndex(o => o.value === String(v)); } });
  return (domLib = lib);
}

// The page's markup without the scripts that run here; template and JSON scripts stay, as the page reads them.
function pageMarkup(html) {
  return String(html).replace(/<script\b([^>]*)>[\s\S]*?<\/script\s*>/gi, (m, attrs) => {
    if (/\bsrc\s*=/i.test(attrs)) return '';
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs);
    return !type || /^(text|application)\/(javascript|ecmascript)$/i.test(type[1]) ? '' : m;
  });
}

// Builds the window for one page. Web APIs come from Node; anything that hands back bytes is copied into
// the page's own Uint8Array and ArrayBuffer, so instanceof checks in the page code hold.
function makeWindow(extra, markup) {
  const ctx = vm.createContext({});
  const inner = vm.runInContext('({ Uint8Array, ArrayBuffer, Promise })', ctx);
  const toInnerAB = (ab) => { const out = new inner.ArrayBuffer(ab.byteLength); new inner.Uint8Array(out).set(new Uint8Array(ab)); return out; };
  const wrapAB = (p) => p.then((v) => (v instanceof ArrayBuffer ? toInnerAB(v) : v));
  const subtle = webcrypto.subtle;
  const innerSubtle = {};
  for (const name of ['encrypt', 'decrypt', 'sign', 'verify', 'digest', 'generateKey', 'deriveKey', 'deriveBits', 'importKey', 'exportKey', 'wrapKey', 'unwrapKey']) {
    innerSubtle[name] = (...a) => inner.Promise.resolve(wrapAB(subtle[name](...a)));
  }
  class TextEncoderX { get encoding() { return 'utf-8'; } encode(s = '') { return new inner.Uint8Array(new TextEncoder().encode(s)); } encodeInto(s, u) { return new TextEncoder().encodeInto(s, u); } }
  let doc, dwin = null;
  if (typeof markup === 'string') {
    dwin = dom().parseHTML(markup); doc = dwin.document;
    // linkedom has no document.implementation; pages build a detached document with it to read back HTML they wrote.
    if (!doc.implementation) Object.defineProperty(doc, 'implementation', { configurable: true, value: {
      createHTMLDocument(title) { const d = dom().parseHTML('<!doctype html><html><head><title></title></head><body></body></html>').document; if (title !== undefined) d.title = String(title); return d; },
      hasFeature: () => true } });
  }
  else { doc = stub(); doc.readyState = 'loading'; }
  const g = {
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {}, table() {}, group() {}, groupEnd() {}, time() {}, timeEnd() {} },
    TextEncoder: TextEncoderX, TextDecoder, atob, btoa, URL, URLSearchParams, Intl,
    crypto: { getRandomValues: (a) => webcrypto.getRandomValues(a), randomUUID: () => webcrypto.randomUUID(), subtle: innerSubtle },
    structuredClone, queueMicrotask,
    setTimeout: (f, ms, ...a) => setTimeout(() => { try { if (typeof f === 'function') f(...a); } catch {} }, ms),
    clearTimeout, setInterval: () => 0, clearInterval: () => {},
    requestAnimationFrame: () => 0, cancelAnimationFrame: () => {}, requestIdleCallback: () => 0,
    performance: { now: () => performance.now(), mark() {}, measure() {} },
    CompressionStream: globalThis.CompressionStream, DecompressionStream: globalThis.DecompressionStream,
    EventTarget: globalThis.EventTarget, AbortController: globalThis.AbortController, AbortSignal: globalThis.AbortSignal,
    Blob: globalThis.Blob, Response: globalThis.Response, ReadableStream: globalThis.ReadableStream,
    document: doc, localStorage: new MemoryStorage(), sessionStorage: new MemoryStorage(),
    navigator: { userAgent: 'Finister runner', language: 'en-US', languages: ['en-US'], clipboard: stub(), hardwareConcurrency: 1 },
    location: { href: 'https://runner.invalid/', origin: 'https://runner.invalid', protocol: 'https:', host: 'runner.invalid', hostname: 'runner.invalid', pathname: '/', search: '', hash: '', reload() {}, assign() {}, replace() {} },
    history: { pushState() {}, replaceState() {}, back() {} },
    matchMedia: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => stub(), getSelection: () => stub(),
    ResizeObserver: Quiet, IntersectionObserver: Quiet, MutationObserver: Quiet,
    Event: class Event { constructor(type) { this.type = type; } }, CustomEvent: class CustomEvent { constructor(type, o) { this.type = type; this.detail = o && o.detail; } },
    HTMLElement: class HTMLElement {}, Element: class Element {}, Node: class Node {}, Image: class Image {},
    alert() {}, confirm: () => false, prompt: () => null, open: () => null, print() {}, scrollTo() {}, focus() {}, blur() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true, postMessage() {},
    innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1,
    fetch: undefined, XMLHttpRequest: undefined, WebSocket: undefined, Worker: undefined,
  };
  if (dwin) for (const k of ['HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'EventTarget', 'DocumentFragment', 'Text', 'HTMLTemplateElement', 'NodeFilter']) if (dwin[k]) g[k] = dwin[k];
  Object.assign(ctx, g, extra || {});
  vm.runInContext('globalThis.window = globalThis; globalThis.self = globalThis; globalThis.top = globalThis; globalThis.parent = globalThis;', ctx);
  return ctx;
}

// Runs the scripts and returns { tools, errors }. tools is the page's FinisterTools object (it lives in the
// page's context; callers turn answers into plain JSON).
function loadPage(scripts, opts = {}) {
  const globals = Object.assign({}, opts.globals);
  if (globals.DOMParser) {
    // Screen code sometimes parses a stand-in value; only real text reaches the XML parser.
    const Real = globals.DOMParser;
    const Html = typeof opts.markup === 'string' ? dom().DOMParser : null;
    globals.DOMParser = class DOMParser { parseFromString(s, type) { if (typeof s !== 'string') throw new TypeError('DOMParser needs text'); return Html && /^text\/html$/i.test(type) ? new Html().parseFromString(s, type) : new Real({ onError() {} }).parseFromString(s, type); } };
  }
  const ctx = makeWindow(globals, opts.markup);
  const errors = [];
  scripts.forEach((s, i) => {
    try { new vm.Script(s.code, { filename: `${opts.name || 'page'}#${s.id || i}.js` }).runInContext(ctx, { timeout: opts.timeoutMs || 5000 }); }
    catch (e) { errors.push({ script: s.id || i, message: String(e && e.message).slice(0, 300) }); }
  });
  const tools = ctx.FinisterTools && typeof ctx.FinisterTools === 'object' ? ctx.FinisterTools : {};
  return { tools, errors };
}

// The packed form kept in the repository: the page's scripts and manifest, and its markup only when its tools need it.
function packPage(html, slug, opts = {}) {
  const manifest = pageManifest(html);
  if (!manifest) throw new Error('no finister-tools-manifest on the page');
  const scripts = pageScripts(html);
  if (!scripts.some(s => s.id === 'finister-tools-layer' || /\bFinisterTools\b/.test(s.code))) throw new Error('no finister-tools-layer on the page');
  const packed = { format: 1, slug, page: manifest.page || null, pageSha256: createHash('sha256').update(html).digest('hex'), manifest, scripts };
  if (opts.markup) packed.markup = pageMarkup(html);
  return packed;
}

module.exports = { pageScripts, pageManifest, pageMarkup, loadPage, packPage };
