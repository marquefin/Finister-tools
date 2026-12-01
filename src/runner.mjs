// Finister tool runner: list, describe and run Finister tools over HTTP, plus an MCP door at /mcp.
// Finister Global Trust, founder Marque Treyvaughn Finister.
import { Hono } from 'hono';
import { createHash, timingSafeEqual } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';

export const LIMITS = {
  runMs: 2000,               // time allowed per run
  requestBytes: 1_000_000,   // 1 MB per request
  fileRequestBytes: 5_000_000, // 5 MB for tools that take file bytes
  answerBytes: 1_000_000,    // 1 MB per answer
  perMinute: 60,             // runs per key per minute (per running copy)
  perDay: 5000,              // runs per key per day (per running copy)
};
const FILE_TOOLS = new Set(['fgt.set46.dicom-part10', 'fgt.set45.kerberos-keytab']);

const sha256 = (s) => createHash('sha256').update(String(s)).digest();

// Keys: RUNNER_KEY holds one or more keys (comma separated); RUNNER_KEY_SHA256 holds hex SHA-256
// hashes of keys. Either may be empty. With neither set, nothing but /v1/health answers.
function keyChecker(env) {
  const hashes = [];
  for (const k of String(env.RUNNER_KEY || '').split(',').map(s => s.trim()).filter(Boolean)) hashes.push(sha256(k));
  for (const h of String(env.RUNNER_KEY_SHA256 || '').split(',').map(s => s.trim().toLowerCase()).filter(s => /^[0-9a-f]{64}$/.test(s))) hashes.push(Buffer.from(h, 'hex'));
  return {
    configured: hashes.length > 0,
    // Returns a short, non-secret label for the key (first 8 hex of its hash), or null.
    check(header) {
      const m = /^Bearer\s+(.+)$/i.exec(header || '');
      if (!m) return null;
      const got = sha256(m[1].trim());
      for (const h of hashes) if (timingSafeEqual(got, h)) return got.toString('hex').slice(0, 8);
      return null;
    },
  };
}

// In-memory rate limits. Each running copy keeps its own counts; a shared store comes later.
function rateLimiter() {
  const minute = new Map(), day = new Map();
  return (label) => {
    const now = Date.now(), m = Math.floor(now / 60000), d = Math.floor(now / 86400000);
    const mk = label + ':' + m, dk = label + ':' + d;
    const mc = (minute.get(mk) || 0) + 1, dc = (day.get(dk) || 0) + 1;
    if (minute.size > 10000) minute.clear();
    if (day.size > 10000) day.clear();
    minute.set(mk, mc); day.set(dk, dc);
    if (mc > LIMITS.perMinute) return 'E_RATE_MINUTE';
    if (dc > LIMITS.perDay) return 'E_RATE_DAY';
    return null;
  };
}

function summary(t) {
  return { id: t.meta.id, name: t.meta.name, version: t.meta.version, set: t.meta.set, setName: t.meta.setName, description: t.meta.description, async: !!t.meta.async };
}
function detail(t) {
  const m = t.meta;
  return { id: m.id, name: m.name, version: m.version, set: m.set, setName: m.setName, description: m.description, specs: m.specs, async: !!m.async, inputSchema: m.inputSchema, outputSchema: m.outputSchema, example: m.example, page: t.page, credit: m.credit };
}
function search(tools, q, set, limit) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const t of tools.values()) {
    if (set != null && set !== '' && String(t.meta.set) !== String(set)) continue;
    const hay = [t.meta.id, t.meta.name, t.meta.description, (t.meta.specs || []).join(' '), t.meta.setName].join(' ').toLowerCase();
    let score = 0;
    for (const w of words) { if (!hay.includes(w)) { score = -1; break; } score += t.meta.name.toLowerCase().includes(w) ? 3 : 1; }
    if (score >= 0) out.push([score, t]);
  }
  out.sort((a, b) => b[0] - a[0] || a[1].meta.id.localeCompare(b[1].meta.id));
  return out.slice(0, limit || out.length).map(x => summary(x[1]));
}

function err(code, message, extra) { return Object.assign({ ok: false, errors: [{ code, message }] }, extra || {}); }

export function createRunner(tools, env = {}, log = (o) => console.log(JSON.stringify(o))) {
  const keys = keyChecker(env);
  const limit = rateLimiter();
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  const validators = new Map();
  for (const [id, t] of tools) validators.set(id, { input: ajv.compile(t.meta.inputSchema), output: ajv.compile(t.meta.outputSchema) });

  // Runs one tool. Never logs the input or the answer, only sizes, time and the error code.
  async function runTool(id, input, keyLabel, via) {
    const started = Date.now();
    const t = tools.get(id);
    const finish = (status, body) => {
      const ms = Date.now() - started;
      const text = JSON.stringify(body);
      log({ at: new Date(started).toISOString(), via, tool: id, key: keyLabel, status, ms, outBytes: Buffer.byteLength(text), error: body.ok ? null : body.errors?.[0]?.code });
      return { status, body, ms };
    };
    if (!t) return finish(404, err('E_NOT_FOUND', 'No tool with that id.'));
    const rate = limit(keyLabel);
    if (rate) return finish(429, err(rate, rate === 'E_RATE_MINUTE' ? `More than ${LIMITS.perMinute} runs this minute.` : `More than ${LIMITS.perDay} runs today.`));
    if (input === null || typeof input !== 'object' || Array.isArray(input)) return finish(400, err('E_INPUT', 'Input must be a JSON object.'));
    const v = validators.get(id);
    if (!v.input(input)) return finish(400, err('E_SCHEMA', 'Input does not match the tool\'s input schema.', { details: v.input.errors.slice(0, 10).map(e => ({ path: e.instancePath || '/', message: e.message })) }));
    let result;
    try {
      let timer;
      const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('The tool took longer than ' + LIMITS.runMs + ' ms.'), { code: 'E_TIMEOUT' })), LIMITS.runMs); });
      try { result = await Promise.race([Promise.resolve().then(() => t.run(input)), timeout]); } finally { clearTimeout(timer); }
    } catch (e) {
      if (e && e.code === 'E_TIMEOUT') return finish(504, err('E_TIMEOUT', e.message));
      return finish(500, err('E_RUNTIME', 'The tool failed unexpectedly.'));
    }
    result = JSON.parse(JSON.stringify(result));
    if (Buffer.byteLength(JSON.stringify(result)) > LIMITS.answerBytes) return finish(413, err('E_ANSWER_TOO_LARGE', 'The answer is over 1 MB.'));
    if (result && result.ok === false) return finish(422, { ok: false, tool: id, version: t.meta.version, errors: result.errors, credit: t.meta.credit });
    if (!v.output(result)) return finish(500, err('E_OUTPUT_SCHEMA', 'The tool\'s answer did not match its output schema.'));
    const ms = Date.now() - started;
    return finish(200, { ok: true, tool: id, version: t.meta.version, result, ms, credit: t.meta.credit });
  }

  function guard(c) {
    if (!keys.configured) return { res: c.json(err('E_NO_KEY_SET', 'No runner key is set on this deployment.'), 503) };
    const label = keys.check(c.req.header('authorization'));
    if (!label) return { res: c.json(err('E_UNAUTHORIZED', 'Send your runner key as "Authorization: Bearer <key>".'), 401) };
    return { label };
  }

  async function readJson(c, maxBytes) {
    const len = Number(c.req.header('content-length') || 0);
    if (len > maxBytes) return { error: [413, err('E_TOO_LARGE', `Request is over ${maxBytes} bytes.`)] };
    const buf = await c.req.arrayBuffer();
    if (buf.byteLength > maxBytes) return { error: [413, err('E_TOO_LARGE', `Request is over ${maxBytes} bytes.`)] };
    try { return { value: JSON.parse(new TextDecoder().decode(buf) || '{}') }; } catch { return { error: [400, err('E_JSON', 'The body is not valid JSON.')] }; }
  }

  const app = new Hono();
  app.onError((e, c) => { log({ at: new Date().toISOString(), via: 'http', status: 500, error: 'E_SERVER' }); return c.json(err('E_SERVER', 'Something went wrong in the runner.'), 500); });
  app.notFound((c) => c.json(err('E_NOT_FOUND', 'No such route.'), 404));

  app.get('/', (c) => c.json({ ok: true, name: 'Finister tool runner', routes: ['GET /v1/health', 'GET /v1/tools?q=&set=', 'GET /v1/tools/{id}', 'POST /v1/tools/{id}/run', 'POST /mcp'] }));
  app.get('/v1/health', (c) => c.json({ ok: true, tools: tools.size, keySet: keys.configured }));

  app.get('/v1/tools', (c) => {
    const g = guard(c); if (g.res) return g.res;
    const list = search(tools, c.req.query('q'), c.req.query('set'));
    return c.json({ ok: true, count: list.length, tools: list });
  });
  app.get('/v1/tools/:id', (c) => {
    const g = guard(c); if (g.res) return g.res;
    const t = tools.get(c.req.param('id'));
    return t ? c.json({ ok: true, tool: detail(t) }) : c.json(err('E_NOT_FOUND', 'No tool with that id.'), 404);
  });
  app.post('/v1/tools/:id/run', async (c) => {
    const g = guard(c); if (g.res) return g.res;
    const id = c.req.param('id');
    const body = await readJson(c, FILE_TOOLS.has(id) ? LIMITS.fileRequestBytes : LIMITS.requestBytes);
    if (body.error) return c.json(body.error[1], body.error[0]);
    const r = await runTool(id, body.value, g.label, 'http');
    return c.json(r.body, r.status);
  });

  // MCP door: stateless, one server per request, POST only. The runner key is required here too.
  function mcpServer(label) {
    const server = new McpServer({ name: 'finister-tools', version: '0.1.0' });
    const text = (o) => ({ content: [{ type: 'text', text: JSON.stringify(o) }], structuredContent: o });
    server.registerTool('search_tools', {
      title: 'Search Finister tools',
      description: 'Find Finister calculators and developer tools by words in their name, description or specifications. Returns ids to pass to describe_tool and run_tool.',
      inputSchema: { query: z.string().optional().describe('Words to look for, e.g. "iban check digit"'), set: z.number().int().optional().describe('Only tools from this set number'), limit: z.number().int().min(1).max(50).optional() },
      annotations: { readOnlyHint: true },
    }, async ({ query, set, limit: n }) => { const list = search(tools, query, set, n || 20); return text({ count: list.length, tools: list }); });
    server.registerTool('describe_tool', {
      title: 'Describe a Finister tool',
      description: 'Get one tool\'s input schema, output schema, an example input and output, and its specifications.',
      inputSchema: { id: z.string().describe('Tool id, e.g. fgt.set44.check-digit-desk') },
      annotations: { readOnlyHint: true },
    }, async ({ id }) => { const t = tools.get(id); return t ? text({ tool: detail(t) }) : { isError: true, content: [{ type: 'text', text: 'No tool with that id.' }] }; });
    server.registerTool('run_tool', {
      title: 'Run a Finister tool',
      description: 'Run one tool with a JSON input that matches its input schema (see describe_tool). Returns the tool\'s answer.',
      inputSchema: { id: z.string(), input: z.record(z.string(), z.any()).describe('The tool input as a JSON object') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, async ({ id, input }) => {
      const size = Buffer.byteLength(JSON.stringify(input ?? {}));
      if (size > (FILE_TOOLS.has(id) ? LIMITS.fileRequestBytes : LIMITS.requestBytes)) return { isError: true, content: [{ type: 'text', text: 'Input is too large.' }] };
      const r = await runTool(id, input, label, 'mcp');
      return Object.assign(text(r.body), r.body.ok ? {} : { isError: true });
    });
    return server;
  }
  app.post('/mcp', async (c) => {
    const g = guard(c); if (g.res) return g.res;
    const len = Number(c.req.header('content-length') || 0);
    if (len > LIMITS.fileRequestBytes) return c.json(err('E_TOO_LARGE', 'Request is too large.'), 413);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = mcpServer(g.label);
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });
  app.on(['GET', 'DELETE'], '/mcp', (c) => c.json(err('E_METHOD', 'Use POST for /mcp.'), 405));

  return app;
}
