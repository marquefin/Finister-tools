'use strict';
// Runs a link-ready Finister page's own scripts, without a browser, and returns its window.FinisterTools.
// Every page keeps its engine and its tool layer in plain <script> tags. Here each script runs, in page
// order, in a private JavaScript context (node:vm) shaped like a browser window, so the layer calls the
// very same engine functions the page uses. The page's screen code finds a stand-in document that
// accepts anything and draws nothing; its errors are caught and kept, never thrown.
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

// Builds the window for one page. Web APIs come from Node; anything that hands back bytes is copied into
// the page's own Uint8Array and ArrayBuffer, so instanceof checks in the page code hold.
function makeWindow(extra) {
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
  const doc = stub();
  doc.readyState = 'loading';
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
    globals.DOMParser = class DOMParser { parseFromString(s, type) { if (typeof s !== 'string') throw new TypeError('DOMParser needs text'); return new Real({ onError() {} }).parseFromString(s, type); } };
  }
  const ctx = makeWindow(globals);
  const errors = [];
  scripts.forEach((s, i) => {
    try { new vm.Script(s.code, { filename: `${opts.name || 'page'}#${s.id || i}.js` }).runInContext(ctx, { timeout: opts.timeoutMs || 5000 }); }
    catch (e) { errors.push({ script: s.id || i, message: String(e && e.message).slice(0, 300) }); }
  });
  const tools = ctx.FinisterTools && typeof ctx.FinisterTools === 'object' ? ctx.FinisterTools : {};
  return { tools, errors };
}

// The packed form kept in the repository: the page's scripts and manifest, nothing of its markup or styles.
function packPage(html, slug) {
  const manifest = pageManifest(html);
  if (!manifest) throw new Error('no finister-tools-manifest on the page');
  const scripts = pageScripts(html);
  if (!scripts.some(s => s.id === 'finister-tools-layer')) throw new Error('no finister-tools-layer on the page');
  return { format: 1, slug, page: manifest.page || null, pageSha256: createHash('sha256').update(html).digest('hex'), manifest, scripts };
}

module.exports = { pageScripts, pageManifest, loadPage, packPage };
