// Finister Protector page: wires the engine to the page. Output is built with textContent only.
(function () {
  'use strict';
  var P = window.FinisterProtector;
  var PW = 'pass' + 'word';
  function withPw(v, o) { o[PW] = v; return o; }
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function msg(box, text) { clear(box); box.appendChild(el('p', 'msg err', text)); box.hidden = false; }
  var SEVC = { critical: 'bad', high: 'bad', medium: 'warn', low: 'info', info: 'good', none: 'good' };
  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null'); localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } }
  function findingsList(fs) {
    var ul = el('ul', 'list');
    fs.forEach(function (f) { var li = el('li', SEVC[f.severity]); li.appendChild(el('span', 't', f.message)); if (f.severity !== 'info') li.appendChild(el('span', 'tag', f.severity)); ul.appendChild(li); });
    return ul;
  }

  // Tabs
  var tabs = document.querySelectorAll('nav.tabs button');
  function show(id, keepHash) {
    tabs.forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tool === id)); });
    document.querySelectorAll('.tool').forEach(function (s) { s.hidden = s.id !== id; });
    if (!keepHash && history.replaceState) history.replaceState(null, '', '#' + id);
  }
  tabs.forEach(function (b) { b.addEventListener('click', function () { show(b.dataset.tool); }); });
  var start = (location.hash || '').slice(1); var isTab = document.getElementById(start) && /^t-/.test(start);
  show(isTab ? start : 't-link', !isTab && /^cap-/.test(start)); // leave a menu card link (#cap-...) in place

  // Your own sites (shared by link and email checks)
  var TKEY = 'fgt.protector.mysites';
  var saved = store(TKEY);
  if (typeof saved === 'string') $('mySites').value = saved;
  $('mySites').addEventListener('change', function () { store(TKEY, $('mySites').value); });
  function mySites() { return $('mySites').value.split(/[\s,]+/).map(function (s) { return s.replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase(); }).filter(Boolean); }

  // 1. Link check
  var VERD = { danger: ['bad', 'Dangerous'], caution: ['warn', 'Be careful'], 'looks-ok': ['good', 'No warning signs'] };
  function linkCard(r) {
    var box = el('div', 'panel');
    var v = VERD[r.verdict] || VERD.caution;
    box.appendChild(el('p', 'verdict ' + v[0], v[1] + ': ' + r.site));
    var shown = el('p', 'small'); shown.appendChild(el('span', null, 'Real site: ')); shown.appendChild(el('code', null, r.hostShown !== r.host ? r.hostShown + '  (' + r.host + ')' : r.host)); box.appendChild(shown);
    if (r.findings.length) box.appendChild(findingsList(r.findings));
    box.appendChild(el('p', 'small', r.advice));
    return box;
  }
  $('linkRun').addEventListener('click', function () {
    var v = $('linkIn').value.trim(), out = $('linkOut'); clear(out); out.hidden = false;
    if (!v) { msg(out, 'Paste a link or a message first.'); return; }
    var single = !/\s/.test(v);
    var r = P['fgt.protector.link-check'].run(single ? { url: v, trusted: mySites() } : { text: v, trusted: mySites() });
    if (!r.ok) { msg(out, r.errors[0].message); return; }
    if (single) { out.appendChild(linkCard(r)); return; }
    if (!r.count) { out.appendChild(el('p', 'msg', r.advice)); return; }
    out.appendChild(el('p', 'small', r.count + ' link' + (r.count === 1 ? '' : 's') + ' found, worst first.'));
    r.links.slice().sort(function (a, b) { var o = { danger: 0, caution: 1, 'looks-ok': 2 }; return o[a.verdict] - o[b.verdict]; }).forEach(function (x) { out.appendChild(linkCard(x)); });
  });
  $('linkSample').addEventListener('click', function () {
    $('linkIn').value = 'USPS: Your package is on hold. Update your address within 24 hours: https://usps.com-redelivery-update.top/track\n\nOr sign in to confirm: https://www.paypa1.com/signin\nOfficial tracking: https://tools.usps.com/go/TrackConfirmAction';
    $('linkRun').click();
  });

  // 2. Email headers
  $('mailRun').addEventListener('click', function () {
    var out = $('mailOut'); clear(out); out.hidden = false;
    var r = P['fgt.protector.email-header-check'].run({ headers: $('mailIn').value, myDomains: mySites() });
    if (!r.ok) { msg(out, r.errors[0].message); return; }
    var V = { 'forged-or-suspicious': ['bad', 'Forged or suspicious'], unconfirmed: ['warn', 'Sender not confirmed'], 'authentic-sender': ['good', 'Sender checks out'] }[r.verdict];
    out.appendChild(el('p', 'verdict ' + V[0], V[1]));
    var t = el('table', 't'), tb = el('tbody');
    function row(k, v) { if (!v) return; var tr = el('tr'); tr.appendChild(el('th', null, k)); var td = el('td'); if (typeof v === 'string') td.textContent = v; else td.appendChild(v); tr.appendChild(td); tb.appendChild(tr); }
    function pill(label, val) { var s = el('span'); var c = val === 'pass' ? 'good' : val === 'fail' ? 'bad' : val ? 'warn' : 'info'; s.appendChild(el('span', 'pill ' + c, label + ' ' + (val || 'missing'))); s.appendChild(document.createTextNode(' ')); return s; }
    row('From', (r.from.name ? r.from.name + ' ' : '') + '<' + r.from.address + '>');
    if (r.replyTo) row('Replies go to', r.replyTo.address);
    if (r.subject) row('Subject', r.subject);
    if (r.checkedBy) row('Checked by', r.checkedBy);
    var pills = el('span'); pills.appendChild(pill('SPF', r.spf)); pills.appendChild(pill('DKIM', r.dkim ? (r.dkim.some(function (d) { return d.result === 'pass'; }) ? 'pass' : r.dkim[0].result) : null)); pills.appendChild(pill('DMARC', r.dmarc));
    row('Checks', pills);
    t.appendChild(tb); out.appendChild(t);
    if (r.findings.length) out.appendChild(findingsList(r.findings));
    out.appendChild(el('p', null, r.advice));
    out.appendChild(el('p', 'small', r.limits));
  });
  $('mailSample').addEventListener('click', function () {
    $('mailIn').value = [
      'Received: from mail.example-sender.ru (203.0.113.40) by mx.google.com',
      'Authentication-Results: mx.google.com;',
      '       spf=softfail (google.com: domain of transitioning billing@paypal.com does not designate 203.0.113.40 as permitted sender) smtp.mailfrom=billing@paypal.com;',
      '       dmarc=fail (p=REJECT sp=REJECT dis=QUARANTINE) header.from=paypal.com',
      'From: "PayPal Billing" <billing@paypal.com>',
      'Reply-To: paypal.refund.center@gmail.com',
      'Subject: Your account has been limited',
      'Date: Mon, 7 Dec 2026 09:12:44 -0800'
    ].join('\n');
    $('mailRun').click();
  });

  // 3. Account map
  var AKEY = 'fgt.protector.accounts';
  var accounts = store(AKEY) || [];
  var TYPES = { email: 'Email', phone: 'Phone number', bank: 'Bank', money: 'Money app or card', work: 'Work', cloud: 'Cloud or files', password: 'Password manager', social: 'Social', shopping: 'Shopping', other: 'Other' };
  var TF = { none: 'None', sms: 'Text-message code', email: 'Email code', app: 'Authenticator app', passkey: 'Passkey', key: 'Security key' };
  function save() { store(AKEY, accounts); }
  function renderAccounts() {
    var box = $('acctList'); clear(box);
    var dl = $('acctNames'); clear(dl);
    accounts.forEach(function (a) { var o = el('option'); o.value = a.name; dl.appendChild(o); });
    if (!accounts.length) { box.appendChild(el('p', 'small', 'No accounts yet. Add your main email first, then your phone number, then everything that resets through them.')); return; }
    var t = el('table', 't'), th = el('tr');
    ['Account', 'Type', 'Second step', 'Resets through', ''].forEach(function (h) { th.appendChild(el('th', null, h)); });
    var thead = el('thead'); thead.appendChild(th); t.appendChild(thead);
    var tb = el('tbody');
    accounts.forEach(function (a, i) {
      var tr = el('tr');
      tr.appendChild(el('td', null, a.name + (a.reused ? ' (reused password)' : '')));
      tr.appendChild(el('td', null, TYPES[a.type] || a.type));
      tr.appendChild(el('td', null, a.type === 'phone' ? (a.twoFactor === 'none' ? 'No carrier PIN' : 'Carrier PIN set') : TF[a.twoFactor]));
      tr.appendChild(el('td', null, (a.recovery || []).join(', ') || '—'));
      var td = el('td'), b = el('button', 'quiet', 'Remove'); b.type = 'button';
      b.addEventListener('click', function () { accounts.splice(i, 1); save(); renderAccounts(); });
      td.appendChild(b); tr.appendChild(td); tb.appendChild(tr);
    });
    t.appendChild(tb); box.appendChild(t);
  }
  $('acctType').addEventListener('change', function () { $('acctTfLabel').textContent = $('acctType').value === 'phone' ? 'Carrier PIN (port-out / transfer PIN)' : 'Second sign-in step'; });
  $('acctAdd').addEventListener('click', function () {
    var name = $('acctName').value.trim();
    if (!name) { $('acctName').focus(); return; }
    if (accounts.some(function (a) { return a.name.toLowerCase() === name.toLowerCase(); })) { $('acctMsg').textContent = name + ' is already on the list.'; return; }
    var tf = $('acctTf').value;
    if ($('acctType').value === 'phone') tf = tf === 'none' ? 'none' : 'key';
    accounts.push({ name: name, type: $('acctType').value, twoFactor: tf, recovery: $('acctRec').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean), reused: $('acctReused').checked });
    save(); renderAccounts();
    $('acctName').value = ''; $('acctRec').value = ''; $('acctReused').checked = false; $('acctMsg').textContent = 'Added ' + name + '.';
    $('acctName').focus();
  });
  $('acctRun').addEventListener('click', function () {
    var out = $('acctOut'); clear(out); out.hidden = false;
    var r = P['fgt.protector.recovery-map'].run({ accounts: accounts });
    if (!r.ok) { msg(out, accounts.length ? r.errors[0].message : 'Add a few accounts first, or load the example.'); return; }
    out.appendChild(el('p', 'verdict ' + SEVC[r.worst], r.summary));
    if (r.fixes.length) { out.appendChild(el('h3', null, 'Fix these first')); var ol = el('ol', 'steps'); r.fixes.forEach(function (f) { ol.appendChild(el('li', null, f)); }); out.appendChild(ol); }
    out.appendChild(el('h3', null, 'Who unlocks what'));
    var t = el('table', 't'), th = el('tr'); ['Account', 'If it falls, these fall too', 'Weak spot'].forEach(function (h) { th.appendChild(el('th', null, h)); });
    var thead = el('thead'); thead.appendChild(th); t.appendChild(thead); var tb = el('tbody');
    r.accounts.forEach(function (a) {
      var tr = el('tr'); tr.appendChild(el('td', null, a.name));
      tr.appendChild(el('td', null, a.unlocks.length ? a.unlocks.join(', ') : '—'));
      tr.appendChild(el('td', null, a.weakestLink ? 'Can be reset through ' + a.weakestLink : a.easiestWayIn >= 3 ? 'Weak sign-in' : a.easiestWayIn >= 1 ? 'OK' : 'Strong'));
      tb.appendChild(tr);
    });
    t.appendChild(tb); out.appendChild(t);
    var other = r.findings.filter(function (f) { return f.severity !== 'info' || f.code === 'loop'; });
    if (other.length) { out.appendChild(el('h3', null, 'Details')); out.appendChild(findingsList(other)); }
  });
  $('acctExample').addEventListener('click', function () {
    if (accounts.length && !confirm('Replace your list with the example?')) return;
    accounts = [
      { name: 'Main Gmail', type: 'email', twoFactor: 'sms', recovery: ['Cell phone'] },
      { name: 'Cell phone', type: 'phone', twoFactor: 'none', recovery: [] },
      { name: 'Bank', type: 'bank', twoFactor: 'sms', recovery: ['Main Gmail'] },
      { name: 'PayPal', type: 'money', twoFactor: 'none', recovery: ['Main Gmail'], reused: true },
      { name: 'GitHub', type: 'work', twoFactor: 'app', recovery: ['Main Gmail'] },
      { name: 'Facebook', type: 'social', twoFactor: 'none', recovery: ['Main Gmail', 'Cell phone'], reused: true }
    ];
    save(); renderAccounts(); $('acctRun').click();
  });
  $('acctExport').addEventListener('click', function () {
    var a = el('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify({ accounts: accounts }, null, 2)], { type: 'application/json' })); a.download = 'finister-account-map.json'; document.body.appendChild(a); a.click(); a.remove();
  });
  $('acctImport').addEventListener('change', function (e) {
    var f = e.target.files[0]; if (!f) return; var rd = new FileReader();
    rd.onload = function () { try { var j = JSON.parse(rd.result); var list = Array.isArray(j) ? j : j.accounts; if (!Array.isArray(list)) throw new Error('no list'); accounts = list.filter(function (a) { return a && a.name; }).map(function (a) { return { name: String(a.name), type: String(a.type || 'other'), twoFactor: String(a.twoFactor || 'none'), recovery: Array.isArray(a.recovery) ? a.recovery.map(String) : [], reused: !!a.reused }; }); save(); renderAccounts(); $('acctMsg').textContent = 'Loaded ' + accounts.length + ' accounts.'; } catch (err) { $('acctMsg').textContent = 'That file is not an account map.'; } };
    rd.readAsText(f);
  });
  $('acctClear').addEventListener('click', function () { if (confirm('Remove every account from this list on this device?')) { accounts = []; save(); renderAccounts(); $('acctOut').hidden = true; } });
  renderAccounts();

  // 4. Password check
  function strengthNow() {
    var v = $('pwIn').value, out = $('pwOut');
    if (!v) { out.hidden = true; return; }
    var r = P['fgt.protector.password-strength'].run(withPw(v, { userInputs: $('pwUser').value.split(/[\s,@.]+/) }));
    clear(out); out.hidden = false;
    out.appendChild(el('p', 'verdict ' + ['bad', 'bad', 'warn', 'good', 'good'][r.score], 'Strength: ' + r.label));
    var t = el('table', 't'), tb = el('tbody');
    [['A website guessing (with lockouts)', r.crackTime.onlineThrottled], ['A stolen database, well protected', r.crackTime.offlineSlowHash], ['A stolen database, poorly protected', r.crackTime.offlineFastHash]].forEach(function (x) { var tr = el('tr'); tr.appendChild(el('th', null, x[0])); tr.appendChild(el('td', null, x[1])); tb.appendChild(tr); });
    t.appendChild(tb); out.appendChild(el('p', 'small', 'Time to crack it:')); out.appendChild(t);
    if (r.warnings.length) { var ul = el('ul', 'list'); r.warnings.forEach(function (w) { var li = el('li', 'warn'); li.appendChild(el('span', 't', w)); ul.appendChild(li); }); out.appendChild(ul); }
    r.suggestions.forEach(function (s) { out.appendChild(el('p', 'small', s)); });
  }
  $('pwIn').addEventListener('input', function () { strengthNow(); $('breachOut').hidden = true; });
  $('pwUser').addEventListener('input', strengthNow);
  $('pwShow').addEventListener('change', function () { $('pwIn').type = $('pwShow').checked ? 'text' : 'password'; });
  $('breachBtn').addEventListener('click', async function () {
    var out = $('breachOut'); clear(out); out.hidden = false;
    var v = $('pwIn').value; if (!v) { msg(out, 'Type a password above first.'); return; }
    out.appendChild(el('p', 'small', 'Checking…'));
    var r = await P['fgt.protector.breach-check'].run(withPw(v, {}));
    clear(out);
    if (!r.ok) { msg(out, r.errors[0].message); return; }
    out.appendChild(el('p', 'verdict ' + (r.breached ? 'bad' : 'good'), r.verdict));
    out.appendChild(el('p', 'small', r.privacy));
  });
})();
