// Finister Architect engine: maps the Finister calculators, sets and agents and links them into workflows.
// Reads the catalog in catalog.js (built from every public page's manifest). Nothing is sent anywhere.
(function (root) {
  'use strict';
  var C = root.FinisterCatalog || (typeof require === 'function' ? require('./catalog.js') : null);
  var SITE = 'https://marquefin.github.io/Finister-tools/';

  function isObj(x) { return x && typeof x === 'object' && !Array.isArray(x); }
  function fail(code, message) { return { ok: false, errors: [{ code: code, message: message }] }; }
  function words(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9.\- ]+/g, ' ').split(/[\s]+/).filter(function (w) { return w.length > 1 && STOP.indexOf(w) < 0; }); }
  var STOP = ['the', 'a', 'an', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'my', 'me', 'i', 'is', 'it', 'do', 'how', 'can', 'what', 'with', 'from', 'want', 'need', 'help', 'tool', 'tools', 'calculator', 'calculators', 'make', 'get', 'check', 'build', 'your', 'you'];

  // ---- catalog index
  var BY = {}, AGENTS_OF = {};
  function tool(row) {
    var pg = C.pages[row[3]];
    return { id: row[0], name: row[1], set: row[2], setName: pg[1], page: pg[0], url: SITE + pg[0], description: row[4], inputs: row[5], required: row[6], outputs: row[7], agents: AGENTS_OF[row[0]] || [] };
  }
  function init() {
    if (!C) return;
    C.agents.forEach(function (a) { a.tools.forEach(function (id) { (AGENTS_OF[id] = AGENTS_OF[id] || []).push(a.name); }); });
    C.tools.forEach(function (r) { BY[r[0]] = r; });
  }
  init();
  function get(id) { return BY[id] ? tool(BY[id]) : null; }
  function need() { return C ? null : fail('NO_CATALOG', 'The tool catalog did not load. Reload the page.'); }

  // ---- 1. find tools
  function findTools(input) {
    var nc = need(); if (nc) return nc;
    if (!isObj(input) || !String(input.query || '').trim()) return fail('NO_QUERY', 'Type what you want to do or a tool name.');
    var q = String(input.query).trim().toLowerCase(), ws = words(q), limit = Math.max(1, Math.min(50, Number(input.limit) || 12));
    var agent = input.agent ? String(input.agent) : '';
    if (!ws.length && !BY[q]) return fail('NO_QUERY', 'Use a few more specific words.');
    var hits = [];
    C.tools.forEach(function (r) {
      if (agent && (AGENTS_OF[r[0]] || []).indexOf(agent) < 0) return;
      var id = r[0].toLowerCase(), name = r[1].toLowerCase(), desc = r[4].toLowerCase(), setn = String(C.pages[r[3]][1]).toLowerCase(), fields = (r[5].concat(r[7])).join(' ').toLowerCase();
      var score = 0, matched = 0;
      if (id === q) score += 100;
      ws.forEach(function (w) {
        var hit = 0;
        if (new RegExp('\\b' + w.replace(/[.\-]/g, '\\$&')).test(name)) hit += 6; else if (name.indexOf(w) >= 0) hit += 3;
        if (id.indexOf(w) >= 0) hit += 3;
        if (new RegExp('\\b' + w.replace(/[.\-]/g, '\\$&')).test(desc)) hit += 2;
        if (setn.indexOf(w) >= 0) hit += 1;
        if (fields.indexOf(w) >= 0) hit += 1;
        if (hit) matched++;
        score += hit;
      });
      if (ws.length > 1) score *= matched / ws.length; // favour tools that match more of the words
      if (score > 0) hits.push([score, r]);
    });
    hits.sort(function (a, b) { return b[0] - a[0] || (a[1][2] == null) - (b[1][2] == null) || a[1][1].localeCompare(b[1][1]); });
    return { ok: true, query: input.query, total: hits.length, results: hits.slice(0, limit).map(function (h) { var t = tool(h[1]); t.score = Math.round(h[0] * 10) / 10; return t; }),
      note: hits.length ? 'Ranked by how well the name, description and fields match your words.' : 'Nothing matched. Try other words, such as the standard or file type (DMARC, GRIB, METAR, CSV).' };
  }

  // ---- 2. workflow builder (playbooks)
  function expand(pb) {
    return { id: pb.id, title: pb.title, agent: pb.agent, goal: pb.goal,
      steps: pb.steps.map(function (s, i) { var t = get(s.tool); return { n: i + 1, tool: s.tool, name: t ? t.name : s.tool, url: t ? t.url : null, setName: t ? t.setName : null, do: s.do, carry: s.carry, found: !!t }; }) };
  }
  function workflowBuilder(input) {
    var nc = need(); if (nc) return nc;
    input = isObj(input) ? input : {};
    var list = C.playbooks.map(function (p) { return { id: p.id, title: p.title, agent: p.agent, goal: p.goal, steps: p.steps.length }; });
    if (input.id) {
      var pb = C.playbooks.filter(function (p) { return p.id === input.id; })[0];
      if (!pb) return fail('NO_PLAYBOOK', 'No workflow with that id. Leave it out to list them.');
      return { ok: true, workflow: expand(pb), playbooks: list };
    }
    var ws = words(input.goal);
    if (!ws.length) return { ok: true, playbooks: list, note: 'Describe your goal, or pick a workflow by id.' };
    var scored = C.playbooks.map(function (p) {
      var hay = (p.title + ' ' + p.goal + ' ' + p.words).toLowerCase(), s = 0;
      ws.forEach(function (w) { if (new RegExp('\\b' + w.replace(/[.\-]/g, '\\$&')).test(hay)) s += 2; else if (hay.indexOf(w) >= 0) s += 1; });
      return [s, p];
    }).filter(function (x) { return x[0] > 0; }).sort(function (a, b) { return b[0] - a[0]; });
    var res = { ok: true, goal: input.goal, playbooks: list };
    if (scored.length) {
      res.workflow = expand(scored[0][1]);
      res.alsoConsider = scored.slice(1, 3).map(function (x) { return { id: x[1].id, title: x[1].title }; });
    } else {
      var f = findTools({ query: input.goal, limit: 6 });
      res.workflow = null;
      res.suggestedTools = f.ok ? f.results.map(function (t) { return { id: t.id, name: t.name, url: t.url }; }) : [];
      res.note = 'No ready-made workflow fits yet. These tools match your words; add them to a custom workflow and check the chain.';
    }
    return res;
  }

  // ---- 3. chain check
  function chainCheck(input) {
    var nc = need(); if (nc) return nc;
    if (!isObj(input) || !Array.isArray(input.tools) || !input.tools.length) return fail('NO_TOOLS', 'Give the tool ids in the order you will use them.');
    if (input.tools.length > 25) return fail('TOO_MANY', 'Up to 25 steps.');
    var steps = [], missing = [];
    input.tools.forEach(function (id, i) {
      var t = get(String(id));
      if (!t) { missing.push(String(id)); steps.push({ n: i + 1, tool: String(id), found: false }); return; }
      steps.push({ n: i + 1, tool: t.id, name: t.name, url: t.url, found: true, required: t.required, inputs: t.inputs, outputs: t.outputs });
    });
    // carry notes from playbooks that use the same pair in the same order
    var carryNote = {};
    C.playbooks.forEach(function (p) { for (var k = 0; k + 1 < p.steps.length; k++) carryNote[p.steps[k].tool + '>' + p.steps[k + 1].tool] = p.steps[k].carry; });
    var links = [], typed = 0;
    for (var i = 0; i < steps.length; i++) {
      var s = steps[i];
      if (!s.found) continue;
      var avail = {};
      for (var j = 0; j < i; j++) if (steps[j].found) steps[j].outputs.forEach(function (o) { avail[o] = steps[j].n; });
      s.fromEarlier = s.inputs.filter(function (k) { return avail[k]; }).map(function (k) { return { field: k, fromStep: avail[k] }; });
      s.youType = s.required.filter(function (k) { return !avail[k]; });
      typed += s.youType.length;
      if (i > 0 && steps[i - 1].found) {
        var prev = steps[i - 1], same = prev.outputs.filter(function (o) { return s.inputs.indexOf(o) >= 0; });
        links.push({ from: prev.n, to: s.n, sameNameFields: same, carry: carryNote[prev.tool + '>' + s.tool] || null });
      }
    }
    var auto = links.filter(function (l) { return l.sameNameFields.length; }).length;
    var verdict = missing.length ? 'missing-tools' : 'ready';
    return { ok: true, verdict: verdict, steps: steps, links: links, missing: missing,
      headline: missing.length ? missing.length + ' tool id(s) are not on the site: ' + missing.join(', ')
        : steps.length + ' steps, all on the site. ' + auto + ' hand-off(s) share field names; you type ' + typed + ' required value(s) yourself.',
      note: 'Hand-offs are matched by field name only; check the units and meaning before copying a value from one tool to the next.' };
  }

  // ---- 4. agent map
  function agentMap(input) {
    var nc = need(); if (nc) return nc;
    input = isObj(input) ? input : {};
    var onAny = {};
    var rows = C.agents.map(function (a) {
      var sets = {}, here = 0;
      a.tools.forEach(function (id) { onAny[id] = 1; var r = BY[id]; if (r) { here++; if (r[2] != null) sets[r[2]] = 1; } });
      return { agent: a.name, page: a.page ? SITE + a.page : null, tools: a.tools.length, onSite: here, sets: Object.keys(sets).map(Number).sort(function (x, y) { return x - y; }) };
    });
    var unassigned = C.tools.filter(function (r) { return !onAny[r[0]]; });
    var res = { ok: true, totals: { tools: C.tools.length, pages: C.pages.length, agents: C.agents.length, onAnAgent: C.tools.length - unassigned.length, onNoAgent: unassigned.length, playbooks: C.playbooks.length, generated: C.generated }, agents: rows };
    if (input.agent) {
      var a = C.agents.filter(function (x) { return x.name.toLowerCase() === String(input.agent).toLowerCase() || x.name.toLowerCase() === 'finister ' + String(input.agent).toLowerCase(); })[0];
      if (!a) return fail('NO_AGENT', 'No agent by that name. Agents: ' + C.agents.map(function (x) { return x.name; }).join(', ') + '.');
      res.agent = a.name;
      res.agentTools = a.tools.map(function (id) { var t = get(id); return t ? { id: id, name: t.name, set: t.set, setName: t.setName, url: t.url } : { id: id, name: id, missing: true }; });
    }
    var bySet = {};
    unassigned.forEach(function (r) { var k = C.pages[r[3]][1]; bySet[k] = (bySet[k] || 0) + 1; });
    res.unassignedBySet = Object.keys(bySet).map(function (k) { return { set: k, tools: bySet[k] }; }).sort(function (x, y) { return y.tools - x.tools; }).slice(0, 15);
    res.note = 'Tools on no agent are still on the site and in search; an agent list just groups tools for one kind of work.';
    return res;
  }

  // ---- 5. export
  function workflowExport(input) {
    var nc = need(); if (nc) return nc;
    if (!isObj(input)) return fail('BAD_INPUT', 'Give a workflow id or a list of steps.');
    var title, steps;
    if (input.id) {
      var pb = C.playbooks.filter(function (p) { return p.id === input.id; })[0];
      if (!pb) return fail('NO_PLAYBOOK', 'No workflow with that id.');
      title = pb.title; steps = pb.steps.map(function (s) { return { tool: s.tool, do: s.do, carry: s.carry }; });
    } else if (Array.isArray(input.steps) && input.steps.length) {
      title = String(input.title || 'My Finister workflow').slice(0, 80);
      steps = input.steps.map(function (s) { return typeof s === 'string' ? { tool: s } : { tool: String(s.tool || ''), do: s.do ? String(s.do).slice(0, 300) : '', carry: s.carry ? String(s.carry).slice(0, 200) : '' }; });
    } else return fail('BAD_INPUT', 'Give a workflow id or a list of steps.');
    if (steps.length > 25) return fail('TOO_MANY', 'Up to 25 steps.');
    var bad = steps.filter(function (s) { return !BY[s.tool]; }).map(function (s) { return s.tool; });
    if (bad.length) return fail('UNKNOWN_TOOL', 'Not on the site: ' + bad.join(', ') + '.');
    var full = steps.map(function (s, i) { var t = get(s.tool); return { n: i + 1, tool: t.id, name: t.name, url: t.url, do: s.do || '', carry: s.carry || '', required: t.required }; });
    var md = ['# ' + title, '', 'Built with Finister Architect (' + SITE + 'architect/).', ''];
    full.forEach(function (s) {
      md.push('- [ ] **' + s.n + '. ' + s.name + '** (`' + s.tool + '`): ' + s.url);
      if (s.do) md.push('  - Do: ' + s.do);
      if (s.carry) md.push('  - Carry on: ' + s.carry);
      if (s.required.length) md.push('  - You type: ' + s.required.join(', '));
    });
    var calls = full.map(function (s) {
      var body = {}; s.required.forEach(function (k) { body[k] = '<' + k + '>'; });
      return '# ' + s.n + '. ' + s.name + '\ncurl -s -X POST "$FINISTER_RUNNER_URL/v1/tools/' + s.tool + '/run" \\\n  -H "Authorization: Bearer $FINISTER_KEY" -H "Content-Type: application/json" \\\n  -d \'' + JSON.stringify(body).replace(/'/g, "'\\''") + '\'';
    });
    return { ok: true, title: title, plan: { title: title, made: 'Finister Architect', steps: full }, markdown: md.join('\n') + '\n', runnerCalls: calls.join('\n\n') + '\n',
      note: 'Runner calls are templates: set FINISTER_RUNNER_URL and FINISTER_KEY yourself and fill each <value>. A tool not yet on the runner answers 409 E_NOT_RUNNABLE; use its page instead.' };
  }

  var api = {
    _helpers: { get: get, catalog: C },
    'fgt.architect.find-tools': { id: 'fgt.architect.find-tools', run: findTools },
    'fgt.architect.workflow-builder': { id: 'fgt.architect.workflow-builder', run: workflowBuilder },
    'fgt.architect.chain-check': { id: 'fgt.architect.chain-check', run: chainCheck },
    'fgt.architect.agent-map': { id: 'fgt.architect.agent-map', run: agentMap },
    'fgt.architect.workflow-export': { id: 'fgt.architect.workflow-export', run: workflowExport }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.FinisterTools = root.FinisterTools || {}; Object.keys(api).forEach(function (k) { if (k !== '_helpers') root.FinisterTools[k] = api[k]; }); root.FinisterArchitect = api; }
})(typeof window !== 'undefined' ? window : globalThis);
