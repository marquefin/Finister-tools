'use strict';
// Runs every catalog example through the extracted code and compares the answer.
const assert = require('node:assert');
const path = require('node:path');
const { loadAll } = require('../src/registry.cjs');

(async () => {
  const tools = loadAll();
  let pass = 0, fail = 0;
  for (const [id, t] of tools) {
    try {
      const got = await t.run(structuredClone(t.meta.example.input));
      assert.deepStrictEqual(JSON.parse(JSON.stringify(got)), t.meta.example.output);
      pass++;
    } catch (e) { fail++; console.log('FAIL', id, String(e.message).slice(0, 400)); }
  }
  console.log(`${pass} passed, ${fail} failed, ${tools.size} tools`);
  process.exit(fail ? 1 : 0);
})();
