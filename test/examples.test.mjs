// Loads every packed page through the store, runs every example, and checks that a copy runs its original.
import assert from 'node:assert';
import { createStore } from '../src/store.mjs';
import { localSource } from './local-source.mjs';

const src = localSource();
const orig = src.rows_.find(r => r.tool_id === 'fgt.set44.check-digit-desk');
const copy = { ...orig, tool_id: 'fgt.test.copy-of-check-digits', copy_of: orig.tool_id, page_url: 'https://claude.ai/artifact/NotLoaded123' };
const broken = { ...orig, tool_id: 'fgt.test.wrong-example', copy_of: orig.tool_id, example: { input: orig.example.input, output: { ok: true, nope: 1 } } };
src.rows = (rows => async () => rows.concat([copy, broken]))(src.rows_);
const store = createStore(src);
const s = await store.ready();
let fail = 0;
for (const [id, t] of s.tools) {
  const want = id === 'fgt.test.wrong-example' ? 'failed' : 'passed';
  if (t.test.status !== want) { fail++; console.log('FAIL', id, t.test.status, t.test.error); }
}
try {
  assert.equal(s.tools.get(copy.tool_id).meta.runsAs, orig.tool_id);
  assert.equal(s.tools.get(copy.tool_id).runnable, true);
  assert.equal(s.tools.get('fgt.test.wrong-example').test.error, 'E_EXAMPLE_MISMATCH');
  assert.equal(src.writes.length, s.tools.size); assert.equal(s.tests.failed, 1); // first run writes every status
} catch (e) { fail++; console.log('FAIL', e.message); }
const pages = s.pages.filter(p => p.loaded).length;
console.log(`${s.tests.passed} passed, ${s.tests.failed} failed (1 expected), ${s.tools.size} tools, ${pages} pages, ${s.pages.reduce((a, p) => a + p.scriptErrors, 0)} page script errors`);
process.exit(fail ? 1 : 0);
