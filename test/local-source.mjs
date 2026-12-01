// A stand-in for the database, built from the packed pages in pages/: one row per manifest tool, one pin per
// page. Used by the tests only.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export function localSource(extraRows = []) {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'pages');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'index.json').sort();
  const rows = [], pins = [], texts = new Map();
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const p = JSON.parse(text);
    const sha = createHash('sha256').update(text).digest('hex');
    texts.set(sha, text);
    pins.push({ page_url: p.manifest.page, path: 'pages/' + f, sha256: sha, commit: '0'.repeat(40) });
    for (const t of p.manifest.tools) rows.push({ tool_id: t.id, name: t.name, version: t.version, set_number: t.set, set_name: t.setName, description: t.description, specs: t.specs, input_schema: t.inputSchema, output_schema: t.outputSchema, example: t.example, credit: t.credit, page_url: p.manifest.page, copy_of: null, test_status: 'passed', runner_status: null, runner_error: null });
  }
  const writes = [];
  return {
    rows: async () => rows.concat(extraRows),
    pages: async () => pins,
    keyHashes: async () => [],
    code: async (p) => texts.get(p.sha256),
    writeStatus: async (list) => { writes.push(...list); },
    writes, rows_: rows,
  };
}
