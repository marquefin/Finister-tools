// Finister Angel page: wires the engine to the page. Output is built with textContent only.
(function () {
  'use strict';
  var A = window.FinisterAngel;
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null'); localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } }
  function linkA(l) { var a = el('a', null, l.name); a.href = l.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; }
  function linksBox(ls) { var d = el('div', 'links'); ls.forEach(function (l) { d.appendChild(linkA(l)); }); return d; }

  // Tabs
  var tabs = document.querySelectorAll('nav.tabs button');
  function show(id, keepHash) {
    tabs.forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tool === id)); });
    document.querySelectorAll('.tool').forEach(function (s) { s.hidden = s.id !== id; });
    if (!keepHash && history.replaceState) history.replaceState(null, '', '#' + id);
  }
  tabs.forEach(function (b) { b.addEventListener('click', function () { show(b.dataset.tool); }); });
  var start = (location.hash || '').slice(1); var isTab = document.getElementById(start) && /^t-/.test(start);
  show(isTab ? start : 't-scam', !isTab && /^cap-/.test(start)); // leave a menu card link (#cap-...) in place

  // 1. Is this a scam?
  var VERD = { 'likely-scam': 'bad', suspicious: 'warn', 'some-caution': 'info', 'no-common-signs': 'good' };
  $('scamRun').addEventListener('click', function () {
    var out = $('scamOut'); clear(out); out.hidden = false;
    var r = A['fgt.angel.scam-check'].run({ text: $('scamIn').value });
    if (!r.ok) { out.appendChild(el('p', 'msg err', r.errors[0].message)); return; }
    var box = el('div', 'panel');
    box.appendChild(el('p', 'verdict ' + VERD[r.verdict], r.headline));
    if (r.kind) {
      var k = el('p'); k.appendChild(el('b', null, 'Looks like: ' + r.kind.name + '. ')); k.appendChild(document.createTextNode(r.kind.what)); box.appendChild(k);
      if (r.alsoLooksLike.length) box.appendChild(el('p', 'small', 'Also has signs of: ' + r.alsoLooksLike.join(', ') + '.'));
    }
    if (r.flags.length) {
      box.appendChild(el('p', null, 'What Angel noticed:'));
      var ul = el('ul', 'list');
      r.flags.forEach(function (f) { var li = el('li', f.weight >= 6 ? 'bad' : f.weight >= 4 ? 'warn' : 'info'); li.appendChild(el('span', 't', f.says)); if (f.quote) li.appendChild(el('span', 'small', ' "' + f.quote + '"')); ul.appendChild(li); });
      box.appendChild(ul);
    }
    if (r.links.length) {
      box.appendChild(el('p', null, 'Links in it (not opened):'));
      var lu = el('ul', 'list');
      r.links.forEach(function (l) { var li = el('li', l.verdict === 'danger' ? 'bad' : l.verdict === 'caution' ? 'warn' : 'good'); li.appendChild(el('code', null, l.site)); li.appendChild(el('span', 't', ' ' + (l.why || 'No warning signs in the address.'))); lu.appendChild(li); });
      box.appendChild(lu);
    }
    box.appendChild(el('p', null, 'What to do:'));
    var ol = el('ol'); r.whatToDo.forEach(function (t) { ol.appendChild(el('li', null, t)); }); box.appendChild(ol);
    if (r.report.length) { box.appendChild(el('p', null, 'Report it here:')); box.appendChild(linksBox(r.report)); }
    var lost = el('p', 'small'); var b = el('button', 'quiet', 'I already paid or shared something'); b.type = 'button';
    b.addEventListener('click', function () { show('t-help'); $('helpPick').value = /code|password/i.test($('scamIn').value) ? 'gave-password' : 'sent-money'; $('helpRun').click(); });
    lost.appendChild(b); box.appendChild(lost);
    out.appendChild(box);
  });
  $('scamSample').addEventListener('click', function () {
    $('scamIn').value = 'This is the Social Security Administration. Your SSN has been suspended due to suspicious activity and there is a warrant for your arrest. To avoid legal action you must pay today with Target gift cards. Do not tell anyone at the store what they are for.';
    $('scamRun').click();
  });

  // 2. I've been hacked
  var sits = A['fgt.angel.recovery-plan'].run({}).situations;
  sits.forEach(function (s) { var o = el('option', null, s.title); o.value = s.id; $('helpPick').appendChild(o); });
  $('helpRun').addEventListener('click', function () {
    var out = $('helpOut'); clear(out); out.hidden = false;
    var p = A['fgt.angel.recovery-plan'].run({ situation: $('helpPick').value });
    var box = el('div', 'panel');
    if (!p.ok) { box.appendChild(el('p', 'msg err', p.errors[0].message)); out.appendChild(box); return; }
    box.appendChild(el('p', 'verdict warn', p.title + ': here\'s what to do'));
    box.appendChild(el('p', 'small', p.note));
    var ol = el('ol', 'steps');
    p.steps.forEach(function (s) { var li = el('li'); li.appendChild(el('span', 'when', s.when)); li.appendChild(document.createTextNode(' ' + s.step)); if (s.links.length) li.appendChild(linksBox(s.links)); ol.appendChild(li); });
    box.appendChild(ol);
    out.appendChild(box);
  });

  // 3. Family safety checklist
  var FKEY = 'fgt.angel.checklist';
  function drawFamily() {
    var done = store(FKEY) || [];
    var r = A['fgt.angel.safety-checklist'].run({ done: done });
    $('famScore').textContent = r.percent + '% done. ' + r.message;
    var list = $('famList'); clear(list);
    var group = '';
    r.items.forEach(function (it) {
      if (it.group !== group) { group = it.group; list.appendChild(el('h3', null, group)); }
      var row = el('div', 'checkitem');
      var cb = el('input'); cb.type = 'checkbox'; cb.id = 'ck-' + it.id; cb.checked = it.done;
      cb.addEventListener('change', function () { var d = store(FKEY) || []; d = d.filter(function (x) { return x !== it.id; }); if (cb.checked) d.push(it.id); store(FKEY, d); drawFamily(); });
      var lab = el('label'); lab.htmlFor = cb.id; lab.appendChild(el('span', null, it.text));
      if (it.links.length) lab.appendChild(linksBox(it.links));
      row.appendChild(cb); row.appendChild(lab); list.appendChild(row);
    });
  }
  $('famReset').addEventListener('click', function () { store(FKEY, []); drawFamily(); });
  drawFamily();

  // 4. Which tool?
  function find() {
    var out = $('findOut'); clear(out); out.hidden = false;
    var r = A['fgt.angel.tool-finder'].run({ need: $('findIn').value });
    if (!r.ok) { out.appendChild(el('p', 'msg err', r.errors[0].message)); return; }
    out.appendChild(el('p', null, 'Try this:'));
    r.suggestions.forEach(function (s) {
      var a = el('a', null, s.tool); a.href = s.link;
      if (s.link.charAt(0) === '#') a.addEventListener('click', function (e) { e.preventDefault(); show(s.link.slice(1)); });
      var p = el('p'); p.appendChild(a); out.appendChild(p);
    });
  }
  $('findRun').addEventListener('click', find);
  $('findIn').addEventListener('keydown', function (e) { if (e.key === 'Enter') find(); });
})();
