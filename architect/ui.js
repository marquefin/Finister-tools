// Finister Architect page: wires the engine to the page. Output is built with textContent only.
(function () {
  'use strict';
  var A = window.FinisterArchitect, C = window.FinisterCatalog;
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null'); localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } }
  function link(text, url) { var a = el('a', null, text); a.href = url; a.target = '_blank'; a.rel = 'noopener'; return a; }
  function btn(text, cls, fn) { var b = el('button', cls || null, text); b.type = 'button'; b.addEventListener('click', fn); return b; }
  function err(out, r) { out.appendChild(el('p', 'msg err', r.errors[0].message)); }

  // Tabs
  var tabs = document.querySelectorAll('nav.tabs button');
  function show(id, keepHash) {
    tabs.forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tool === id)); });
    document.querySelectorAll('.tool').forEach(function (s) { s.hidden = s.id !== id; });
    if (!keepHash && history.replaceState) history.replaceState(null, '', '#' + id);
  }
  tabs.forEach(function (b) { b.addEventListener('click', function () { show(b.dataset.tool); }); });
  var start = (location.hash || '').slice(1); var isTab = document.getElementById(start) && /^t-/.test(start);
  show(isTab ? start : 't-flow', !isTab && /^cap-/.test(start));

  if (!C) { document.querySelectorAll('.tool').forEach(function (s) { s.insertBefore(el('p', 'msg err', 'The tool catalog did not load. Reload the page.'), s.firstChild); }); return; }
  $('catCount').textContent = C.tools.length.toLocaleString('en-US') + ' tools on ' + C.pages.length + ' pages, ' + C.agents.length + ' agents and ' + C.playbooks.length + ' ready-made workflows (catalog of ' + C.generated + ')';

  // My workflow (composer), saved in this browser
  var KEY = 'fgt.architect.mine';
  var mine = store(KEY) || { title: 'My Finister workflow', steps: [] };
  function save() { store(KEY, mine); drawMine(); }
  function addStep(id, doText, carry) {
    if (mine.steps.length >= 25) { alertMine('Up to 25 steps.'); return; }
    mine.steps.push({ tool: id, do: doText || '', carry: carry || '' }); save(); flash('Added to My workflow (' + mine.steps.length + ' steps).');
  }
  function flash(t) { var f = $('flash'); f.textContent = t; f.hidden = false; clearTimeout(flash.t); flash.t = setTimeout(function () { f.hidden = true; }, 2500); }
  function alertMine(t) { var o = $('mineOut'); clear(o); o.hidden = false; o.appendChild(el('p', 'msg err', t)); }
  function drawMine() {
    var list = $('mineList'); clear(list);
    $('mineTitle').value = mine.title;
    if (!mine.steps.length) { list.appendChild(el('p', 'small', 'No steps yet. Add tools from Find tools or load a ready-made workflow.')); return; }
    var ol = el('ol', 'steps');
    mine.steps.forEach(function (s, i) {
      var t = A._helpers.get(s.tool), li = el('li');
      var head = el('div', 'stephead');
      if (t) head.appendChild(link(t.name, t.url)); else head.appendChild(el('span', 'msg err', s.tool + ' (not on the site)'));
      head.appendChild(el('code', 'small', ' ' + s.tool));
      var ctl = el('span', 'ctl');
      ctl.appendChild(btn('Up', 'quiet', function () { if (i) { var x = mine.steps[i - 1]; mine.steps[i - 1] = s; mine.steps[i] = x; save(); } }));
      ctl.appendChild(btn('Down', 'quiet', function () { if (i < mine.steps.length - 1) { var x = mine.steps[i + 1]; mine.steps[i + 1] = s; mine.steps[i] = x; save(); } }));
      ctl.appendChild(btn('Remove', 'quiet', function () { mine.steps.splice(i, 1); save(); }));
      head.appendChild(ctl);
      li.appendChild(head);
      var note = el('input'); note.type = 'text'; note.placeholder = 'What to do in this step (optional)'; note.value = s.do || ''; note.setAttribute('aria-label', 'What to do in step ' + (i + 1));
      note.addEventListener('change', function () { s.do = note.value.slice(0, 300); store(KEY, mine); });
      li.appendChild(note);
      ol.appendChild(li);
    });
    list.appendChild(ol);
  }
  $('mineTitle').addEventListener('change', function () { mine.title = $('mineTitle').value.slice(0, 80) || 'My Finister workflow'; store(KEY, mine); });
  $('mineClear').addEventListener('click', function () { mine.steps = []; save(); clear($('mineOut')); $('mineOut').hidden = true; });
  $('mineCheck').addEventListener('click', function () {
    var out = $('mineOut'); clear(out); out.hidden = false;
    if (!mine.steps.length) return alertMine('Add at least one step first.');
    var r = A['fgt.architect.chain-check'].run({ tools: mine.steps.map(function (s) { return s.tool; }) });
    if (!r.ok) return err(out, r);
    var box = el('div', 'panel');
    box.appendChild(el('p', 'verdict ' + (r.verdict === 'ready' ? 'good' : 'bad'), r.headline));
    var ol = el('ol', 'steps');
    r.steps.forEach(function (s, i) {
      var li = el('li');
      if (!s.found) { li.appendChild(el('span', 'msg err', s.tool + ' is not on the site.')); ol.appendChild(li); return; }
      li.appendChild(el('b', null, s.name));
      if (s.fromEarlier.length) li.appendChild(el('div', 'small', 'Can take from earlier steps: ' + s.fromEarlier.map(function (f) { return f.field + ' (step ' + f.fromStep + ')'; }).join(', ')));
      li.appendChild(el('div', 'small', s.youType.length ? 'You type: ' + s.youType.join(', ') : 'Nothing required to type; fill what fits.'));
      var l = r.links.filter(function (x) { return x.to === s.n; })[0];
      if (l && l.carry) li.appendChild(el('div', 'small', 'From the step before, carry: ' + l.carry));
      ol.appendChild(li);
    });
    box.appendChild(ol);
    box.appendChild(el('p', 'small', r.note));
    out.appendChild(box);
  });
  function copyBox(label, text, name) {
    var wrap = el('div', 'panel'); wrap.appendChild(el('p', null, label));
    var ta = el('textarea', 'mono'); ta.value = text; ta.readOnly = true; ta.setAttribute('aria-label', label); wrap.appendChild(ta);
    var row = el('div', 'row');
    row.appendChild(btn('Copy', null, function () { ta.select(); if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { flash('Copied.'); }, function () { flash('Select the text and copy it.'); }); }));
    row.appendChild(btn('Download', 'quiet', function () { var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name; document.body.appendChild(a); a.click(); a.remove(); }));
    wrap.appendChild(row); return wrap;
  }
  function exportTo(out, r) {
    clear(out); out.hidden = false;
    if (!r.ok) return err(out, r);
    out.appendChild(copyBox('Checklist (Markdown)', r.markdown, 'finister-workflow.md'));
    out.appendChild(copyBox('Plan (JSON)', JSON.stringify(r.plan, null, 2) + '\n', 'finister-workflow.json'));
    out.appendChild(copyBox('Runner call templates', r.runnerCalls, 'finister-workflow.sh'));
    out.appendChild(el('p', 'small', r.note));
  }
  $('mineExport').addEventListener('click', function () {
    if (!mine.steps.length) return alertMine('Add at least one step first.');
    exportTo($('mineOut'), A['fgt.architect.workflow-export'].run({ title: mine.title, steps: mine.steps }));
  });
  drawMine();

  // Build a workflow from a goal
  function drawWorkflow(out, r) {
    clear(out); out.hidden = false;
    if (!r.ok) return err(out, r);
    var box = el('div', 'panel');
    if (r.workflow) {
      var w = r.workflow;
      box.appendChild(el('p', 'verdict good', w.title));
      box.appendChild(el('p', null, w.goal));
      box.appendChild(el('p', 'small', 'Mostly ' + w.agent + ' work. ' + w.steps.length + ' steps:'));
      var ol = el('ol', 'steps');
      w.steps.forEach(function (s) {
        var li = el('li'); var h = el('div', 'stephead');
        h.appendChild(s.url ? link(s.name, s.url) : el('span', null, s.name));
        if (s.setName) h.appendChild(el('span', 'small', ' in ' + s.setName));
        li.appendChild(h); li.appendChild(el('div', null, s.do));
        if (s.carry) li.appendChild(el('div', 'small', 'Carry on: ' + s.carry));
        ol.appendChild(li);
      });
      box.appendChild(ol);
      var row = el('div', 'row');
      row.appendChild(btn('Make it my workflow', null, function () { mine = { title: w.title, steps: w.steps.map(function (s) { return { tool: s.tool, do: s.do, carry: s.carry }; }) }; save(); show('t-mine'); }));
      row.appendChild(btn('Export', 'quiet', function () { exportTo($('flowExport'), A['fgt.architect.workflow-export'].run({ id: w.id })); }));
      box.appendChild(row);
      if (r.alsoConsider && r.alsoConsider.length) {
        var also = el('p', 'small', 'Also close: ');
        r.alsoConsider.forEach(function (a) { also.appendChild(btn(a.title, 'quiet', function () { drawWorkflow(out, A['fgt.architect.workflow-builder'].run({ id: a.id })); })); });
        box.appendChild(also);
      }
    } else {
      box.appendChild(el('p', 'verdict info', r.note || 'No ready-made workflow fits.'));
      var ul = el('ul', 'list');
      (r.suggestedTools || []).forEach(function (t) { var li = el('li'); li.appendChild(link(t.name, t.url)); li.appendChild(btn('Add', 'quiet', function () { addStep(t.id); })); ul.appendChild(li); });
      box.appendChild(ul);
    }
    out.appendChild(box);
    clear($('flowExport')); $('flowExport').hidden = true;
  }
  $('flowRun').addEventListener('click', function () { drawWorkflow($('flowOut'), A['fgt.architect.workflow-builder'].run({ goal: $('flowGoal').value })); });
  $('flowGoal').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('flowRun').click(); });
  $('flowSample').addEventListener('click', function () { $('flowGoal').value = 'Stop people spoofing email from my domain'; $('flowRun').click(); });
  var pbl = $('playbookList');
  C.playbooks.forEach(function (p) { pbl.appendChild(btn(p.title, 'quiet chip', function () { $('flowGoal').value = ''; drawWorkflow($('flowOut'), A['fgt.architect.workflow-builder'].run({ id: p.id })); })); });

  // Find tools
  C.agents.forEach(function (a) { var o = el('option', null, a.name); o.value = a.name; $('findAgent').appendChild(o); });
  $('findRun').addEventListener('click', function () {
    var out = $('findOut'); clear(out); out.hidden = false;
    var r = A['fgt.architect.find-tools'].run({ query: $('findIn').value, agent: $('findAgent').value, limit: 20 });
    if (!r.ok) return err(out, r);
    out.appendChild(el('p', 'small', r.total ? 'Showing ' + r.results.length + ' of ' + r.total + ' matches.' : r.note));
    var ul = el('ul', 'results');
    r.results.forEach(function (t) {
      var li = el('li'); var h = el('div', 'stephead');
      h.appendChild(link(t.name, t.url)); h.appendChild(el('span', 'small', ' · ' + (t.set != null ? 'Set ' + t.set + ' ' : '') + t.setName));
      h.appendChild(btn('Add to my workflow', 'quiet', function () { addStep(t.id); }));
      li.appendChild(h); li.appendChild(el('div', null, t.description));
      var meta = el('div', 'small'); meta.appendChild(el('code', null, t.id)); if (t.agents.length) meta.appendChild(document.createTextNode(' · on ' + t.agents.join(', ')));
      li.appendChild(meta); ul.appendChild(li);
    });
    out.appendChild(ul);
  });
  $('findIn').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('findRun').click(); });
  $('findSample').addEventListener('click', function () { $('findIn').value = 'tide'; $('findRun').click(); });

  // Agent map
  function drawMap(agent) {
    var out = $('mapOut'); clear(out); out.hidden = false;
    var r = A['fgt.architect.agent-map'].run({ agent: agent });
    if (!r.ok) return err(out, r);
    var t = r.totals, box = el('div', 'panel');
    box.appendChild(el('p', 'verdict info', t.tools.toLocaleString('en-US') + ' tools: ' + t.onAnAgent + ' on an agent, ' + t.onNoAgent.toLocaleString('en-US') + ' on the site for anyone'));
    var tb = el('table', 'grid'); var h = el('tr'); ['Agent', 'Tools', 'Sets it draws on', ''].forEach(function (c) { h.appendChild(el('th', null, c)); }); tb.appendChild(h);
    r.agents.forEach(function (a) {
      var tr = el('tr'); var n = el('td'); if (a.page) n.appendChild(link(a.agent, a.page)); else n.textContent = a.agent; tr.appendChild(n);
      tr.appendChild(el('td', null, String(a.tools))); tr.appendChild(el('td', null, a.sets.length ? a.sets.length + ' sets' : 'its own page'));
      var td = el('td'); td.appendChild(btn('List tools', 'quiet', function () { drawMap(a.agent); })); tr.appendChild(td);
      tb.appendChild(tr);
    });
    box.appendChild(tb);
    if (r.agentTools) {
      box.appendChild(el('h3', null, r.agent + ': ' + r.agentTools.length + ' tools'));
      var ul = el('ul', 'list');
      r.agentTools.forEach(function (x) { var li = el('li'); if (x.missing) li.textContent = x.id + ' (not on the site)'; else { li.appendChild(link(x.name, x.url)); li.appendChild(el('span', 'small', ' · ' + (x.set != null ? 'Set ' + x.set + ' ' : '') + x.setName)); } ul.appendChild(li); });
      box.appendChild(ul);
    }
    box.appendChild(el('h3', null, 'Biggest sets with tools on no agent yet'));
    var u = el('ul', 'list'); r.unassignedBySet.forEach(function (s) { u.appendChild(el('li', null, s.set + ': ' + s.tools)); }); box.appendChild(u);
    box.appendChild(el('p', 'small', r.note));
    out.appendChild(box);
  }
  $('mapRun').addEventListener('click', function () { drawMap(); });
})();
