'use strict';
// Loads every set's tools, each into its own private scope, and joins them with the catalog.
const sets = require('./sets.generated.cjs');
const { DOMParser } = require('@xmldom/xmldom');

function loadAll() {
  const tools = new Map();
  for (const s of sets) {
    // Browser APIs a few tools expect (XML parsing for ISO 20022 batches).
    const scope = { DOMParser };
    const impl = s.load(scope, undefined);
    for (const t of s.manifest.tools) {
      if (tools.has(t.id)) throw new Error(`${t.id}: listed twice`);
      if (!impl[t.id] || typeof impl[t.id].run !== 'function') throw new Error(`${t.id}: listed in the catalog but has no code`);
      tools.set(t.id, { meta: t, setName: s.manifest.setName, page: s.manifest.page, run: impl[t.id].run });
    }
  }
  return tools;
}
module.exports = { loadAll };
