// Finister Guard Tester: checks pasted HTTP response headers in the browser.
// Nothing is sent anywhere. Output is built with textContent only.
(function () {
  'use strict';

  function parseHeaders(text) {
    var h = {}; var cookies = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var m = line.match(/^\s*([A-Za-z0-9!#$%&'*+.^_`|~-]+)\s*:\s*(.*)$/);
      if (!m) return;
      var k = m[1].toLowerCase(); var v = m[2].trim();
      if (k === 'set-cookie') { cookies.push(v); return; }
      h[k] = h[k] ? h[k] + ', ' + v : v;
    });
    return { h: h, cookies: cookies };
  }

  function parseCsp(v) {
    var d = {};
    String(v || '').split(';').forEach(function (part) {
      var t = part.trim().split(/\s+/).filter(Boolean);
      if (!t.length) return;
      var name = t[0].toLowerCase();
      if (!(name in d)) d[name] = t.slice(1);
    });
    return d;
  }

  function check(text) {
    var p = parseHeaders(text); var h = p.h; var out = [];
    function add(level, title, detail) { out.push({ level: level, title: title, detail: detail }); }

    // HTTPS enforcement
    var hsts = h['strict-transport-security'];
    if (!hsts) add('bad', 'No Strict-Transport-Security (HSTS)', 'Browsers may still try plain HTTP first, where a network attacker can step in. Send it over HTTPS, for example: max-age=31536000; includeSubDomains.');
    else {
      var age = +((hsts.match(/max-age\s*=\s*"?(\d+)/i) || [])[1] || 0);
      var days = Math.round(age / 86400);
      if (age < 15552000) add('warn', 'HSTS is short (' + days + (days === 1 ? ' day)' : ' days)'), 'Six months (15552000 seconds) or more is the usual minimum; a year is common.');
      else add('good', 'HSTS is on', 'Browsers will only use HTTPS for ' + Math.round(age / 86400) + ' days after a visit.');
      if (!/includesubdomains/i.test(hsts)) add('info', 'HSTS does not cover subdomains', 'Add includeSubDomains once every subdomain serves HTTPS.');
    }

    // Content-Security-Policy
    var cspV = h['content-security-policy']; var trial = h['content-security-policy-report-only'];
    var csp = parseCsp(cspV);
    if (!cspV && !trial) add('bad', 'No Content-Security-Policy', 'A CSP limits which scripts can run, which blunts cross-site scripting. If you cannot set headers, a <meta http-equiv="Content-Security-Policy"> tag in each page also works, without frame-ancestors or reporting.');
    else if (!cspV) add('warn', 'CSP is in report-only mode', 'It reports problems but blocks nothing yet. Switch to Content-Security-Policy once the reports are quiet.');
    if (cspV) {
      var script = csp['script-src'] || csp['default-src'];
      if (!script) add('warn', 'CSP sets no script-src or default-src', 'Without one of these, scripts from anywhere are allowed.');
      else {
        var hasNonceOrHash = script.some(function (s) { return /^'(nonce|sha256|sha384|sha512)-/i.test(s); });
        var strictDyn = script.indexOf("'strict-dynamic'") >= 0;
        if (script.indexOf("'unsafe-inline'") >= 0 && !hasNonceOrHash && !strictDyn) add('warn', "Scripts allow 'unsafe-inline'", 'Inline scripts, including injected ones, can run. Hashes or nonces for your own inline scripts are safer.');
        if (script.indexOf("'unsafe-eval'") >= 0) add('warn', "Scripts allow 'unsafe-eval'", 'Code built from strings can run. Keep it only if a library truly needs it.');
        if (script.some(function (s) { return s === '*' || s === 'https:' || s === 'http:' || s === 'data:'; })) add('warn', 'Scripts may load from almost anywhere', 'A source of *, https:, http: or data: lets an attacker host a script elsewhere and load it.');
        if (script.indexOf("'unsafe-inline'") < 0 && script.indexOf("'unsafe-eval'") < 0) add('good', 'CSP limits scripts', 'Only listed sources can run scripts.');
      }
      var obj = csp['object-src'] || csp['default-src'];
      if (!obj || obj.join(' ') !== "'none'") add('warn', "object-src is not 'none'", 'Plugin content can get around the script rules. Add object-src \'none\'.');
      if (!csp['base-uri']) add('warn', 'CSP has no base-uri', 'An injected <base> tag can redirect relative script addresses. base-uri does not fall back to default-src.');
    }

    // Framing
    var fa = csp['frame-ancestors']; var xfo = h['x-frame-options'];
    if (fa || /deny|sameorigin/i.test(xfo || '')) add('good', 'Framing is restricted', fa ? 'CSP frame-ancestors is set.' : 'X-Frame-Options is ' + xfo + '.');
    else add('warn', 'Other sites can show this page in a frame', 'That allows clickjacking. Send X-Frame-Options: DENY or CSP frame-ancestors \'none\' as a header (a meta tag cannot set either).');

    // MIME sniffing
    if (/nosniff/i.test(h['x-content-type-options'] || '')) add('good', 'X-Content-Type-Options: nosniff', 'Browsers will not guess file types, so a text upload cannot run as a script.');
    else add('warn', 'No X-Content-Type-Options: nosniff', 'Browsers may guess a file\'s type and run it as a script.');

    // Referrer
    var rp = (h['referrer-policy'] || '').toLowerCase();
    if (!rp) add('info', 'No Referrer-Policy header', 'Browsers default to strict-origin-when-cross-origin, which is fine. Setting it (or a <meta name="referrer"> tag) makes it explicit.');
    else if (/unsafe-url|no-referrer-when-downgrade/.test(rp)) add('warn', 'Referrer-Policy leaks full addresses', rp + ' sends full page addresses, including any tokens in them, to other sites.');
    else add('good', 'Referrer-Policy is set', rp);

    if (h['permissions-policy']) add('good', 'Permissions-Policy is set', 'It switches off browser features (camera, location and so on) the site does not use.');
    else add('info', 'No Permissions-Policy', 'Optional. It lets a site switch off features it never uses, such as camera or location.');

    // Version leaks
    ['server', 'x-powered-by', 'x-aspnet-version'].forEach(function (k) {
      if (h[k] && /\d/.test(h[k])) add('info', k + ' reveals a version (' + h[k] + ')', 'Exact versions help an attacker pick known bugs. Most servers can hide the number.');
    });

    // Cookies
    p.cookies.forEach(function (c) {
      var name = (c.split('=')[0] || 'cookie').trim();
      var flags = c.toLowerCase();
      var miss = [];
      if (!/;\s*secure/.test(flags)) miss.push('Secure');
      if (!/;\s*httponly/.test(flags)) miss.push('HttpOnly');
      if (!/;\s*samesite\s*=/.test(flags)) miss.push('SameSite');
      if (!miss.length) add('good', 'Cookie ' + name + ' is locked down', 'Secure, HttpOnly and SameSite are all set.');
      else add(miss.indexOf('Secure') >= 0 ? 'bad' : 'warn', 'Cookie ' + name + ' is missing ' + miss.join(', '), 'Secure keeps it off plain HTTP, HttpOnly keeps scripts from reading it, SameSite limits cross-site requests. HttpOnly is fine to skip only if the page\'s own script must read it.');
    });

    // CORS
    var acao = h['access-control-allow-origin'];
    if (acao === '*' && /true/i.test(h['access-control-allow-credentials'] || '')) add('bad', 'CORS allows any site with credentials', 'Browsers refuse this pairing, but it usually means the server would echo any origin. Allow only the sites you trust.');
    else if (acao === '*') add('info', 'CORS allows any site to read responses', 'Fine for public data. Not fine for anything behind a sign-in.');

    return out;
  }

  var order = { bad: 0, warn: 1, info: 2, good: 3 };
  var label = { bad: 'fix', warn: 'improve', info: 'note', good: 'ok' };

  function render(items) {
    var out = document.getElementById('out'); var list = document.getElementById('list'); var score = document.getElementById('score');
    list.textContent = '';
    if (!items) { out.hidden = true; return; }
    items.sort(function (a, b) { return order[a.level] - order[b.level]; });
    var n = { bad: 0, warn: 0, good: 0 };
    items.forEach(function (it) {
      if (it.level in n) n[it.level]++;
      var li = document.createElement('li'); li.className = it.level;
      var t = document.createElement('div'); t.className = 't'; t.textContent = it.title;
      var tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = label[it.level];
      t.appendChild(tag);
      var d = document.createElement('div'); d.className = 'd'; d.textContent = it.detail;
      li.appendChild(t); li.appendChild(d); list.appendChild(li);
    });
    score.textContent = n.bad + ' to fix, ' + n.warn + ' to improve, ' + n.good + ' in good shape';
    out.hidden = false;
  }

  var SAMPLE = 'HTTP/2 200\nserver: nginx/1.18.0\ncontent-type: text/html; charset=utf-8\nstrict-transport-security: max-age=86400\ncontent-security-policy: default-src \'self\'; script-src \'self\' \'unsafe-inline\'\nx-content-type-options: nosniff\nset-cookie: session=abc123; Path=/; HttpOnly';

  document.getElementById('run').addEventListener('click', function () {
    var v = document.getElementById('hdrs').value;
    if (!v.trim()) { render(null); return; }
    render(check(v));
  });
  document.getElementById('sample').addEventListener('click', function () {
    document.getElementById('hdrs').value = SAMPLE; render(check(SAMPLE));
  });
  document.getElementById('clear').addEventListener('click', function () {
    document.getElementById('hdrs').value = ''; render(null);
  });

  // Exposed for the Finister tool runner: JSON in, JSON out.
  window.FinisterTools = window.FinisterTools || {};
  window.FinisterTools.guardHeaderCheck = function (input) {
    var text = typeof input === 'string' ? input : (input && input.headers) || '';
    return { findings: check(text) };
  };
})();
