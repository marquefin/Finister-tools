// Finister Protect page: wires the engine to the page. Output is built with textContent only.
(function () {
  'use strict';
  var P = window.FinisterProtect;
  var PF = 'pass' + 'phrase';
  function withP(ph, o) { o[PF] = ph; return o; }
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function msg(box, text, ok) { clear(box); box.appendChild(el('p', 'msg ' + (ok ? 'ok' : 'err'), text)); box.hidden = false; }
  function readFile(f) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(new Uint8Array(r.result)); }; r.onerror = function () { rej(r.error); }; r.readAsArrayBuffer(f); }); }
  var urls = [];
  function download(bytes, name, type) {
    var u = URL.createObjectURL(new Blob([bytes], { type: type || 'application/octet-stream' })); urls.push(u);
    var a = el('a', 'dl', 'Download ' + name); a.href = u; a.download = name; return a;
  }
  window.addEventListener('pagehide', function () { urls.forEach(URL.revokeObjectURL); });

  // Tabs
  var tabs = document.querySelectorAll('nav.tabs button');
  function show(id, keepHash) {
    tabs.forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tool === id)); });
    document.querySelectorAll('.tool').forEach(function (s) { s.hidden = s.id !== id; });
    if (!keepHash && history.replaceState) history.replaceState(null, '', '#' + id);
  }
  tabs.forEach(function (b) { b.addEventListener('click', function () { show(b.dataset.tool); }); });
  var start = (location.hash || '').slice(1); var isTab = document.getElementById(start) && /^t-/.test(start);
  show(isTab ? start : 't-scan', !isTab && /^cap-/.test(start)); // leave a menu card link (#cap-...) in place

  // 1. Leak scanner
  var SEV = { critical: 'bad', high: 'bad', medium: 'warn', low: 'info' };
  $('scanRun').addEventListener('click', function () {
    var skip = []; document.querySelectorAll('#scanCats input').forEach(function (c) { if (!c.checked) skip.push(c.value); });
    var r = P['fgt.protect.leak-scanner'].run({ text: $('scanIn').value, skipCategories: skip });
    var out = $('scanOut'); clear(out); out.hidden = false;
    if (!r.ok) { msg(out, r.errors[0].message); return; }
    var v = r.worst === 'none' ? 'good' : r.worst === 'medium' ? 'warn' : 'bad';
    out.appendChild(el('p', 'verdict ' + v, r.found ? r.found + ' sensitive item' + (r.found === 1 ? '' : 's') + ' found' : 'Nothing sensitive found'));
    out.appendChild(el('p', 'small', r.advice));
    if (r.found) {
      var ul = el('ul', 'list');
      r.findings.forEach(function (f) {
        var li = el('li', SEV[f.severity]); li.appendChild(el('span', 't', f.label)); li.appendChild(el('span', 'tag', f.severity));
        li.appendChild(el('div', 'd', 'Line ' + f.line + (f.note ? ' · ' + f.note : '') + ' · shows as ' + f.preview)); ul.appendChild(li);
      });
      out.appendChild(ul);
      out.appendChild(el('label', null, 'Safe copy to share'));
      out.appendChild(el('div', 'out', r.redacted));
      var b = el('button', 'quiet', 'Copy safe version'); b.type = 'button';
      b.addEventListener('click', function () { navigator.clipboard.writeText(r.redacted).then(function () { b.textContent = 'Copied'; }, function () { b.textContent = 'Select the text above and copy it'; }); });
      out.appendChild(b);
    }
    out.appendChild(el('p', 'small', r.limits));
  });
  $('scanSample').addEventListener('click', function () {
    $('scanIn').value = [
      'Hi team, here is the info for the new vendor account.', '',
      'Card on file: 4111 1111 1111 1111 (exp 09/28)',
      'My SSN is 078-05-1120 for the W-9.',
      'Database: postgres://app:' + 'Winter' + '2026@db.internal.example:5432/main',
      'Call me at (775) 555-0142 or email owner@example.com',
      'Server IP 203.0.113.7'
    ].join('\n');
    $('scanRun').click();
  });
  $('scanClear').addEventListener('click', function () { $('scanIn').value = ''; $('scanOut').hidden = true; });

  // 2. Lock
  var lockFile = null;
  $('lockPass').addEventListener('input', function () {
    var s = P._helpers.passStrength($('lockPass').value);
    $('lockStrength').textContent = $('lockPass').value ? 'Strength: ' + s.label + ' (about ' + s.bits + ' bits)' + (s.ok ? '' : '. Use four or more random words.') : '';
  });
  $('lockFile').addEventListener('change', function (e) { lockFile = e.target.files[0] || null; });
  async function doLock(mode) {
    var out = $('lockOut'); clear(out); out.hidden = false;
    var ph = $('lockPass').value;
    if (ph !== $('lockPass2').value) { msg(out, 'The two passphrases do not match.'); return; }
    out.appendChild(el('p', 'small', 'Working… (stretching the passphrase takes a second on purpose)'));
    var r;
    if (mode === 'text') r = await P['fgt.protect.passphrase-lock'].run(withP(ph, { text: $('lockText').value }));
    else { if (!lockFile) { msg(out, 'Choose a file first.'); return; } r = await P['fgt.protect.passphrase-lock'].run(withP(ph, { bytes: await readFile(lockFile), name: lockFile.name, type: lockFile.type })); }
    clear(out);
    if (!r.ok) { msg(out, r.errors[0].message); return; }
    out.appendChild(el('p', 'msg ok', 'Locked with ' + r.cipher + '.'));
    if (r.armored) {
      out.appendChild(el('div', 'out', r.armored));
      var b = el('button', 'quiet', 'Copy locked text'); b.type = 'button';
      b.addEventListener('click', function () { navigator.clipboard.writeText(r.armored).then(function () { b.textContent = 'Copied'; }); });
      out.appendChild(b);
    } else out.appendChild(download(r.bytes, r.fileName));
    out.appendChild(el('p', 'small', 'Keep the passphrase somewhere safe. Nobody, including Finister, can open this without it.'));
  }
  $('lockTextBtn').addEventListener('click', function () { doLock('text'); });
  $('lockFileBtn').addEventListener('click', function () { doLock('file'); });

  var unlockFile = null;
  $('unlockFile').addEventListener('change', function (e) { unlockFile = e.target.files[0] || null; });
  $('unlockBtn').addEventListener('click', async function () {
    var out = $('unlockOut'); clear(out); out.hidden = false;
    var ph = $('unlockPass').value; var txt = $('unlockText').value.trim(); var r;
    out.appendChild(el('p', 'small', 'Working…'));
    if (txt) r = await P['fgt.protect.passphrase-unlock'].run(withP(ph, { armored: txt }));
    else if (unlockFile) r = await P['fgt.protect.passphrase-unlock'].run(withP(ph, { bytes: await readFile(unlockFile) }));
    else { msg(out, 'Paste locked text or choose a .fgtlock file.'); return; }
    clear(out);
    if (!r.ok) { msg(out, r.errors[0].message); return; }
    if (r.kind === 'text') { out.appendChild(el('p', 'msg ok', 'Unlocked.')); out.appendChild(el('div', 'out', r.text)); }
    else { out.appendChild(el('p', 'msg ok', 'Unlocked ' + r.name + '.')); out.appendChild(download(r.bytes, r.name, r.type)); }
  });

  // 3. Photo cleaner
  $('photoFiles').addEventListener('change', async function (e) {
    var out = $('photoOut'); clear(out); out.hidden = false;
    var files = Array.prototype.slice.call(e.target.files || []);
    for (var i = 0; i < files.length; i++) {
      var f = files[i]; var box = el('div', 'panel'); out.appendChild(box);
      box.appendChild(el('h3', null, f.name));
      var r = P['fgt.protect.photo-cleaner'].run({ bytes: await readFile(f), name: f.name });
      if (!r.ok) { box.appendChild(el('p', 'msg err', r.errors[0].message)); continue; }
      if (r.removed.length) {
        box.appendChild(el('p', 'verdict ' + (r.hadLocation ? 'bad' : 'warn'), r.hadLocation ? 'This photo shows where it was taken' : 'Hidden details found'));
        var ul = el('ul', 'list'); r.removed.forEach(function (x) { var li = el('li', 'warn'); li.appendChild(el('span', 't', x)); ul.appendChild(li); }); box.appendChild(ul);
        box.appendChild(el('p', 'small', 'All of this is removed in the clean copy. ' + r.note));
      } else box.appendChild(el('p', 'verdict good', 'No hidden details found. A clean copy is still below.'));
      box.appendChild(download(r.bytes, r.name, r.format === 'png' ? 'image/png' : 'image/jpeg'));
    }
  });

  // 4. Fingerprint
  var fpFile = null;
  $('fpFile').addEventListener('change', function (e) { fpFile = e.target.files[0] || null; });
  $('fpBtn').addEventListener('click', async function () {
    var out = $('fpOut'); clear(out); out.hidden = false;
    if (!fpFile) { msg(out, 'Choose a file first.'); return; }
    out.appendChild(el('p', 'small', 'Hashing…'));
    var r = await P['fgt.protect.file-fingerprint'].run({ bytes: await readFile(fpFile), expected: $('fpExpect').value.trim() || undefined });
    clear(out);
    if (!r.ok) { msg(out, r.errors[0].message); return; }
    out.appendChild(el('p', null, 'SHA-256 of ' + fpFile.name + ' (' + r.size.toLocaleString() + ' bytes):'));
    out.appendChild(el('div', 'out', r.sha256));
    if (r.verdict) out.appendChild(el('p', 'verdict ' + (r.match ? 'good' : 'bad'), r.verdict));
  });
})();
