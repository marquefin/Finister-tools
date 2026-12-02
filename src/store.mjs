// The runner's live view of the tools. Names, schemas and examples come from the finister_tools table;
// each page's code comes from the repository at the commit pinned for it in runner_pages, and is only run
// when its SHA-256 matches the pin. A tool marked copy_of runs its original's code, so code shared by
// several pages is loaded, tested and fixed once while every id still lists and describes on its own.
// Finister Global Trust, founder Marque Treyvaughn Finister.
import { createHash } from 'node:crypto';
import pageHost from './page-host.cjs';
import Ajv2020 from 'ajv/dist/2020.js';
import xmldom from '@xmldom/xmldom';
import { canon } from './canon.mjs';
const { loadPage } = pageHost;
const { DOMParser } = xmldom;

export const TEST_MS = 5000;

// The database keeps examples as jsonb, which reorders object keys. A tool may walk its input's keys in order
// (Set 24's SPF budget lists one command per include that way), so when the pinned page's own example is the
// same value as the database's, the page's copy is used: same value, the page's key order.
function exampleFor(r, pageTool) {
  const own = pageTool && (pageTool.example || (Array.isArray(pageTool.examples) ? pageTool.examples[0] : null));
  return own && r.example && canon(own) === canon(r.example) ? own : r.example;
}

function metaFromRow(r, pageTool) {
  return {
    id: r.tool_id, name: r.name, version: r.version, set: r.set_number, setName: r.set_name, description: r.description,
    specs: r.specs || [], async: !!(pageTool && pageTool.async), inputSchema: r.input_schema, outputSchema: r.output_schema,
    example: exampleFor(r, pageTool), credit: r.credit, page: r.page_url, copyOf: r.copy_of || null, pageTested: r.test_status,
  };
}

// source: { rows(), pages(), code(page), keyHashes(), writeStatus(list) }; any may be absent in tests.
export function createStore(source, log = () => {}) {
  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  const compiled = new Map();
  const validator = (schema) => {
    const k = JSON.stringify(schema);
    if (!compiled.has(k)) { try { compiled.set(k, ajv.compile(schema)); } catch (e) { compiled.set(k, Object.assign(() => false, { errors: [{ instancePath: '', message: 'schema does not compile: ' + e.message }] })); } }
    return compiled.get(k);
  };

  const loaded = new Map(); // page sha256 -> { tools, errors, manifestTools }
  let state = { tools: new Map(), pages: [], keys: [], testedAt: null, tests: null, signature: null };
  let refreshing = null, lastCheck = 0;

  async function pageCode(p) {
    if (loaded.has(p.sha256)) return loaded.get(p.sha256);
    let entry;
    try {
      const text = await source.code(p);
      const got = createHash('sha256').update(text).digest('hex');
      if (got !== p.sha256) throw new Error('code hash does not match its pin');
      const packed = JSON.parse(text);
      const { tools, errors } = loadPage(packed.scripts, { name: p.path, globals: { DOMParser }, markup: packed.markup });
      entry = { tools, errors, manifestTools: new Map((packed.manifest.tools || []).map(t => [t.id, t])), error: null };
    } catch (e) {
      entry = { tools: {}, errors: [], manifestTools: new Map(), error: String(e && e.message).slice(0, 300) };
      log({ at: new Date().toISOString(), event: 'page-load', page: p.page_url, error: entry.error });
      return entry; // not cached, so a later refresh tries again
    }
    loaded.set(p.sha256, entry);
    return entry;
  }

  async function build() {
    const [rows, pages, keys] = await Promise.all([source.rows(), source.pages ? source.pages() : [], source.keyHashes ? source.keyHashes() : []]);
    const byPage = new Map();
    for (const p of pages) byPage.set(p.page_url, { pin: p, code: await pageCode(p) });
    const byId = new Map(rows.map(r => [r.tool_id, r]));
    const tools = new Map();
    for (const r of rows) {
      // Follow copy_of to the original (at most 5 steps, so a loop can't hang the runner).
      let orig = r, hops = 0;
      while (orig.copy_of && byId.has(orig.copy_of) && hops++ < 5) orig = byId.get(orig.copy_of);
      const pg = byPage.get(orig.page_url);
      const impl = pg && pg.code.tools[orig.tool_id];
      const runFn = impl && typeof impl.run === 'function' ? impl.run.bind(impl) : null;
      const meta = metaFromRow(r, pg && pg.code.manifestTools.get(orig.tool_id));
      if (orig !== r) meta.runsAs = orig.tool_id;
      tools.set(r.tool_id, { meta, run: runFn, runnable: !!runFn, origin: orig.tool_id, prior: { status: r.runner_status, error: r.runner_error } });
    }
    const pageInfo = [...byPage.values()].map(({ pin, code }) => ({ page: pin.page_url, commit: pin.commit, loaded: !code.error, error: code.error, scriptErrors: code.errors.length, tools: Object.keys(code.tools).length }));
    return { tools, pages: pageInfo, keys };
  }

  function validators(t) { return { input: validator(t.meta.inputSchema), output: validator(t.meta.outputSchema) }; }

  // Runs one tool with a time limit. Returns { result } or { error: code }.
  async function exec(t, input, ms) {
    let timer;
    const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'E_TIMEOUT' })), ms); });
    try { return { result: JSON.parse(JSON.stringify((await Promise.race([Promise.resolve().then(() => t.run(input)), timeout])) ?? null)) }; }
    catch (e) { return { error: e && e.code === 'E_TIMEOUT' ? 'E_TIMEOUT' : 'E_RUNTIME' }; }
    finally { clearTimeout(timer); }
  }

  // Runs every example. A tool passes when its example input is valid, the answer matches the example's
  // answer exactly and fits the output schema.
  async function selfTest(tools) {
    const out = [];
    for (const [id, t] of tools) {
      let status = 'failed', error = null;
      if (!t.runnable) { status = 'untested'; error = 'E_NO_CODE'; }
      else if (!t.meta.example || !('input' in t.meta.example)) { status = 'untested'; error = 'E_NO_EXAMPLE'; }
      else {
        const v = validators(t);
        if (!v.input(t.meta.example.input)) error = 'E_EXAMPLE_INPUT_SCHEMA';
        else {
          const r = await exec(t, structuredClone(t.meta.example.input), TEST_MS);
          if (r.error) error = r.error;
          else if (canon(r.result) !== canon(t.meta.example.output)) error = 'E_EXAMPLE_MISMATCH';
          else if (r.result && r.result.ok !== false && !v.output(r.result)) error = 'E_OUTPUT_SCHEMA';
          else status = 'passed';
        }
      }
      t.test = { status, error };
      out.push({ id, s: status, e: error });
    }
    return out;
  }

  async function refresh() {
    const next = await build();
    const results = await selfTest(next.tools);
    const changed = results.filter(r => { const p = next.tools.get(r.id).prior; return p.status !== r.s || (p.error || null) !== r.e; });
    if (changed.length && source.writeStatus) {
      try { await source.writeStatus(changed); } catch (e) { log({ at: new Date().toISOString(), event: 'status-write', error: String(e && e.message).slice(0, 200) }); }
    }
    const count = (s) => results.filter(r => r.s === s).length;
    state = { tools: next.tools, pages: next.pages, keys: next.keys, testedAt: new Date().toISOString(),
      tests: { passed: count('passed'), failed: count('failed'), untested: count('untested'), failing: results.filter(r => r.s === 'failed').map(r => ({ id: r.id, error: r.e })) } };
    log({ at: state.testedAt, event: 'refresh', tools: state.tools.size, runnable: [...state.tools.values()].filter(t => t.runnable).length, passed: state.tests.passed, failed: state.tests.failed, statusWrites: changed.length });
    return state;
  }

  // Cheap check, at most once a minute: reload only when the table or the pins changed.
  async function maybeRefresh() {
    if (!source.signature) return;
    const sig = await source.signature();
    if (sig.data !== state.signature) { await refresh(); state.signature = sig.data; }
    else if (sig.keys) state.keys = sig.keys;
  }

  return {
    async ready() {
      const now = Date.now();
      if (!state.testedAt) {
        if (!refreshing) refreshing = (async () => { const sig = source.signature ? await source.signature() : { data: null }; await refresh(); state.signature = sig.data; lastCheck = Date.now(); })().finally(() => { refreshing = null; });
        await refreshing;
      } else if (now - lastCheck > 60000 && !refreshing) {
        lastCheck = now;
        refreshing = maybeRefresh().catch(e => log({ at: new Date().toISOString(), event: 'refresh', error: String(e && e.message).slice(0, 200) })).finally(() => { refreshing = null; });
      }
      return state;
    },
    get state() { return state; },
    validators, exec,
    refresh: () => refresh(),
    // Checks for changes now (used by the scheduled tick).
    async check() { await this.ready(); if (refreshing) await refreshing; lastCheck = Date.now(); await maybeRefresh(); return state; },
  };
}
