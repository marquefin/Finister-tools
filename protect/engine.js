// Finister Protect engine: keeps your data from leaking.
// Runs in the browser (window.FinisterTools) and in Node (module.exports) for tests.
// Nothing here sends anything over the network.
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- helpers
  function isObj(x) { return x && typeof x === 'object' && !Array.isArray(x); }
  function fail(code, message) { return { ok: false, errors: [{ code: code, message: message }] }; }
  function toHex(buf) {
    var b = new Uint8Array(buf); var s = '';
    for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return s;
  }
  function getCrypto() {
    if (root.crypto && root.crypto.subtle) return root.crypto;
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) return globalThis.crypto;
    throw new Error('This browser has no Web Crypto support.');
  }
  function b64encode(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    var s = ''; for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function b64decode(str) {
    var clean = String(str).replace(/[^A-Za-z0-9+/=]/g, '');
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(clean, 'base64'));
    var bin = atob(clean); var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function utf8(s) { return new TextEncoder().encode(s); }
  function fromUtf8(b) { return new TextDecoder().decode(b); }
  function toBytes(x) {
    if (x instanceof Uint8Array) return x;
    if (x instanceof ArrayBuffer) return new Uint8Array(x);
    if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
    if (typeof x === 'string') return b64decode(x);
    return null;
  }

  // ------------------------------------------------------- 1. leak scanner
  function luhn(d) {
    var sum = 0, alt = false;
    for (var i = d.length - 1; i >= 0; i--) {
      var n = d.charCodeAt(i) - 48;
      if (alt) { n *= 2; if (n > 9) n -= 9; }
      sum += n; alt = !alt;
    }
    return sum % 10 === 0;
  }
  function cardBrand(d) {
    if (/^4/.test(d) && [13, 16, 19].indexOf(d.length) >= 0) return 'Visa';
    if (/^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/.test(d) && d.length === 16) return 'Mastercard';
    if (/^3[47]/.test(d) && d.length === 15) return 'American Express';
    if (/^(6011|65|64[4-9])/.test(d) && d.length >= 16) return 'Discover';
    if (/^35(2[89]|[3-8]\d)/.test(d) && d.length >= 16) return 'JCB';
    if (/^3(0[0-5]|[68])/.test(d) && d.length >= 14) return 'Diners Club';
    return null;
  }
  function ibanOk(s) {
    var t = s.replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(t)) return false;
    var r = t.slice(4) + t.slice(0, 4); var rem = 0;
    for (var i = 0; i < r.length; i++) {
      var c = r.charCodeAt(i); var v = c >= 65 ? String(c - 55) : r[i];
      for (var j = 0; j < v.length; j++) rem = (rem * 10 + (v.charCodeAt(j) - 48)) % 97;
    }
    return rem === 1;
  }
  function abaOk(d) {
    if (!/^\d{9}$/.test(d)) return false;
    var w = [3, 7, 1], s = 0;
    for (var i = 0; i < 9; i++) s += (d.charCodeAt(i) - 48) * w[i % 3];
    return s % 10 === 0 && d !== '000000000';
  }
  function ssnOk(a, g, s) {
    return a !== '000' && a !== '666' && a[0] !== '9' && g !== '00' && s !== '0000';
  }
  function ipv4Ok(s) { return s.split('.').every(function (p) { return +p <= 255 && String(+p) === p; }); }
  function ipPrivate(s) {
    var p = s.split('.').map(Number);
    return p[0] === 10 || p[0] === 127 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254);
  }
  function near(text, idx, re, span) {
    var a = Math.max(0, idx - (span || 40));
    return re.test(text.slice(a, idx));
  }

  // kind: what it is. cat: secret | money | id | contact | network. sev: critical | high | medium | low.
  // valueGroup: which capture group is the sensitive part (default whole match).
  var RULES = [
    { kind: 'private_key', label: 'Private key', cat: 'secret', sev: 'critical', prio: 100,
      re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g },
    { kind: 'aws_access_key', label: 'AWS access key ID', cat: 'secret', sev: 'critical', prio: 90, re: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g },
    { kind: 'github_token', label: 'GitHub token', cat: 'secret', sev: 'critical', prio: 90, re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g },
    { kind: 'anthropic_key', label: 'Anthropic API key', cat: 'secret', sev: 'critical', prio: 92, re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
    { kind: 'openai_key', label: 'OpenAI-style API key', cat: 'secret', sev: 'critical', prio: 89, re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
    { kind: 'stripe_key', label: 'Stripe secret key', cat: 'secret', sev: 'critical', prio: 91, re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
    { kind: 'google_api_key', label: 'Google API key', cat: 'secret', sev: 'critical', prio: 90, re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
    { kind: 'slack_token', label: 'Slack token', cat: 'secret', sev: 'critical', prio: 90, re: /\bxox[abposre]-[A-Za-z0-9-]{10,}\b/g },
    { kind: 'slack_webhook', label: 'Slack webhook URL', cat: 'secret', sev: 'critical', prio: 91, re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]{20,}/g },
    { kind: 'jwt', label: 'Login token (JWT)', cat: 'secret', sev: 'high', prio: 80, re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
    { kind: 'url_password', label: 'Password inside a link or connection string', cat: 'secret', sev: 'critical', prio: 85,
      re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:@\/'"]{1,64}:([^\s@\/'"]{1,128})@[^\s'"]+/gi, valueGroup: 1 },
    { kind: 'assigned_secret', label: 'Password or secret value', cat: 'secret', sev: 'high', prio: 70,
      re: /\b(?:pass(?:word|wd|code)?|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key)\b["']?\s*[:=]\s*["']?([^\s"',;]{6,})/gi, valueGroup: 1 },
    { kind: 'card_number', label: 'Payment card number', cat: 'money', sev: 'high', prio: 60, re: /\b\d(?:[ -]?\d){12,18}\b/g,
      check: function (m) { var d = m.replace(/\D/g, ''); return luhn(d) && !!cardBrand(d) && !/^(\d)\1+$/.test(d); },
      note: function (m) { var d = m.replace(/\D/g, ''); return cardBrand(d) + ' ending ' + d.slice(-4); } },
    { kind: 'iban', label: 'Bank account (IBAN)', cat: 'money', sev: 'high', prio: 58, re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g,
      check: ibanOk },
    { kind: 'routing_account', label: 'Bank routing number', cat: 'money', sev: 'high', prio: 57, re: /\b\d{9}\b/g,
      check: function (m, text, idx) { return abaOk(m) && near(text, idx, /routing|aba|rtn/i); } },
    { kind: 'bank_account', label: 'Bank account number', cat: 'money', sev: 'high', prio: 56, re: /\b\d{6,17}\b/g,
      check: function (m, text, idx) { return near(text, idx, /\b(?:account|acct)\b\s*(?:number|no\.?|#)?\s*[:#]?\s*$/i, 30); } },
    { kind: 'ssn', label: 'Social Security number', cat: 'id', sev: 'high', prio: 65, re: /\b(\d{3})[- ](\d{2})[- ](\d{4})\b/g,
      check: function (m) { var p = m.split(/[- ]/); return ssnOk(p[0], p[1], p[2]); } },
    { kind: 'ssn_bare', label: 'Social Security number', cat: 'id', sev: 'high', prio: 64, re: /\b\d{9}\b/g,
      check: function (m, text, idx) { return ssnOk(m.slice(0, 3), m.slice(3, 5), m.slice(5)) && near(text, idx, /ssn|social security|soc\.? sec/i); } },
    { kind: 'dob', label: 'Date of birth', cat: 'id', sev: 'medium', prio: 50,
      re: /\b(?:dob|d\.o\.b\.|date of birth|birth ?date|born(?: on)?)\b\s*[:\-]?\s*((?:\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4})|(?:\d{4}-\d{2}-\d{2})|(?:[A-Z][a-z]{2,8}\.? \d{1,2},? \d{4}))/gi, valueGroup: 1 },
    { kind: 'id_number', label: 'ID, passport or license number', cat: 'id', sev: 'high', prio: 55,
      re: /\b(?:passport|driver'?s? ?licen[cs]e|DL|license|VA file|file number|member id|policy)\b\s*(?:number|no\.?|#)?\s*[:#]?\s*([A-Z0-9-]{6,15})\b/gi, valueGroup: 1,
      check: function (m) { return /\d/.test(m); } },
    { kind: 'email', label: 'Email address', cat: 'contact', sev: 'medium', prio: 40, re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g },
    { kind: 'phone', label: 'Phone number', cat: 'contact', sev: 'medium', prio: 35, re: /(?:\+?1[ .-]?)?\(?\b[2-9]\d{2}\)?[ .-]?[2-9]\d{2}[ .-]?\d{4}\b/g,
      check: function (m) { var d = m.replace(/\D/g, ''); return d.length === 10 || (d.length === 11 && d[0] === '1'); } },
    { kind: 'ipv4', label: 'IP address', cat: 'network', sev: 'low', prio: 30, re: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
      check: ipv4Ok, note: function (m) { return ipPrivate(m) ? 'private network address' : 'public address'; } }
  ];

  var CATS = { secret: 'Keys and passwords', money: 'Money', id: 'Identity numbers', contact: 'Contact details', network: 'Network' };

  function mask(kind, v) {
    if (kind === 'card_number') { var d = v.replace(/\D/g, ''); return '[CARD ••••' + d.slice(-4) + ']'; }
    if (kind === 'email') { var at = v.indexOf('@'); return v[0] + '•••@' + v.slice(at + 1); }
    return '[' + kind.toUpperCase().replace(/_BARE$/, '') + ' REMOVED]';
  }

  function scanText(input) {
    var text = typeof input === 'string' ? input : (isObj(input) ? input.text : null);
    if (typeof text !== 'string') return fail('NO_TEXT', 'Give text to scan as a string or { text }.');
    if (text.length > 2000000) return fail('TOO_LONG', 'Text is over 2,000,000 characters. Split it up.');
    var skip = isObj(input) && Array.isArray(input.skipCategories) ? input.skipCategories : [];
    var keepEmails = isObj(input) && Array.isArray(input.allow) ? input.allow.map(function (s) { return String(s).toLowerCase(); }) : [];
    var hits = [];
    RULES.forEach(function (r) {
      if (skip.indexOf(r.cat) >= 0) return;
      if (r.valueGroup && r.re.flags.indexOf('d') < 0) r.re = new RegExp(r.re.source, r.re.flags + 'd');
      r.re.lastIndex = 0; var m;
      while ((m = r.re.exec(text))) {
        if (m[0].length === 0) { r.re.lastIndex++; continue; }
        var g = r.valueGroup || 0; var v = m[g]; if (!v) continue;
        var start = g ? m.indices[g][0] : m.index;
        if (r.check && !r.check(v, text, start)) continue;
        if (keepEmails.indexOf(v.toLowerCase()) >= 0) continue;
        hits.push({ kind: r.kind, label: r.label, category: r.cat, severity: r.sev, prio: r.prio, start: start, end: start + v.length, value: v, note: r.note ? r.note(v) : null });
      }
    });
    // Keep the strongest match where matches overlap.
    hits.sort(function (a, b) { return b.prio - a.prio || (b.end - b.start) - (a.end - a.start) || a.start - b.start; });
    var kept = [];
    hits.forEach(function (h) { if (!kept.some(function (k) { return h.start < k.end && k.start < h.end; })) kept.push(h); });
    kept.sort(function (a, b) { return a.start - b.start; });

    var redacted = ''; var pos = 0;
    kept.forEach(function (h) { redacted += text.slice(pos, h.start) + mask(h.kind, h.value); pos = h.end; });
    redacted += text.slice(pos);

    var counts = {}; kept.forEach(function (h) { counts[h.category] = (counts[h.category] || 0) + 1; });
    var worst = kept.some(function (h) { return h.severity === 'critical'; }) ? 'critical' : kept.some(function (h) { return h.severity === 'high'; }) ? 'high' : kept.length ? 'medium' : 'none';
    return {
      ok: true,
      found: kept.length,
      worst: worst,
      counts: counts,
      findings: kept.map(function (h) {
        var line = text.slice(0, h.start).split('\n').length;
        return { kind: h.kind, label: h.label, category: h.category, severity: h.severity, line: line, start: h.start, end: h.end, preview: mask(h.kind, h.value), note: h.note };
      }),
      redacted: redacted,
      advice: worst === 'critical' ? 'Do not share this as it is. A key or password here should also be treated as exposed if it was ever sent anywhere: change it at the service that issued it.'
        : worst === 'high' ? 'Share the redacted copy instead. Card, bank and ID numbers should never go in email, chat or a public post.'
        : worst === 'medium' ? 'Contact details found. Fine for people you trust; use the redacted copy for public posts or AI chats.'
        : 'Nothing sensitive found by these checks.',
      limits: 'Pattern checks for common key formats, card numbers (Luhn-checked), IBANs (mod-97), US SSNs, routing numbers and contact details. Names, street addresses and unusual key formats are not detected.'
    };
  }

  // ------------------------------------------------------- 2. passphrase lock
  // Format (binary): "FGTLOCK1" | ver(1)=1 | iterations(uint32 BE) | salt(16) | iv(12) | AES-256-GCM ciphertext+tag
  // Plaintext inside: headerLen(uint16 BE) | JSON {name,type,size,kind} | content bytes
  var MAGIC = 'FGTLOCK1'; var ITER = 600000; var ARMOR = 'FGTLOCK1:';

  function passStrength(p) {
    p = String(p || '');
    var pool = 0;
    if (/[a-z]/.test(p)) pool += 26; if (/[A-Z]/.test(p)) pool += 26; if (/\d/.test(p)) pool += 10; if (/[^A-Za-z0-9]/.test(p)) pool += 33;
    var bits = p.length ? Math.round(p.length * Math.log2(Math.max(pool, 2))) : 0;
    var words = p.trim().split(/[\s\-_.]+/).filter(function (w) { return w.length >= 3; }).length;
    if (words >= 4) bits = Math.max(bits, words * 11);
    if (/^(.)\1+$/.test(p) || /^(?:password|123456|qwerty|letmein|admin)/i.test(p)) bits = Math.min(bits, 10);
    return { bits: bits, ok: bits >= 60, label: bits >= 80 ? 'strong' : bits >= 60 ? 'good' : bits >= 40 ? 'weak' : 'very weak' };
  }

  async function deriveKey(pass, salt, iter, usage) {
    var c = getCrypto();
    var base = await c.subtle.importKey('raw', utf8(String(pass).normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    return c.subtle.deriveKey({ name: 'PBKDF2', salt: salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
  }

  async function sealBytes(content, meta, pass) {
    var c = getCrypto();
    var salt = c.getRandomValues(new Uint8Array(16)); var iv = c.getRandomValues(new Uint8Array(12));
    var hdr = utf8(JSON.stringify(meta));
    if (hdr.length > 65535) throw new Error('File name is too long.');
    var plain = new Uint8Array(2 + hdr.length + content.length);
    plain[0] = hdr.length >> 8; plain[1] = hdr.length & 255; plain.set(hdr, 2); plain.set(content, 2 + hdr.length);
    var key = await deriveKey(pass, salt, ITER, 'encrypt');
    var ct = new Uint8Array(await c.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, plain));
    var out = new Uint8Array(8 + 1 + 4 + 16 + 12 + ct.length);
    out.set(utf8(MAGIC), 0); out[8] = 1;
    out[9] = (ITER >>> 24) & 255; out[10] = (ITER >>> 16) & 255; out[11] = (ITER >>> 8) & 255; out[12] = ITER & 255;
    out.set(salt, 13); out.set(iv, 29); out.set(ct, 41);
    return out;
  }

  async function openBytes(locked, pass) {
    if (locked.length < 41 + 16 || fromUtf8(locked.subarray(0, 8)) !== MAGIC) throw Object.assign(new Error('This is not a Finister Protect locked file.'), { code: 'NOT_LOCKED' });
    if (locked[8] !== 1) throw Object.assign(new Error('Locked with a newer version of Finister Protect.'), { code: 'VERSION' });
    var iter = ((locked[9] << 24) >>> 0) + (locked[10] << 16) + (locked[11] << 8) + locked[12];
    if (iter < 100000 || iter > 10000000) throw Object.assign(new Error('The file header is damaged.'), { code: 'BAD_HEADER' });
    var key = await deriveKey(pass, locked.slice(13, 29), iter, 'decrypt');
    var plain;
    try { plain = new Uint8Array(await getCrypto().subtle.decrypt({ name: 'AES-GCM', iv: locked.slice(29, 41) }, key, locked.subarray(41))); }
    catch (e) { throw Object.assign(new Error('Wrong passphrase, or the file was changed or damaged.'), { code: 'WRONG_PASS' }); }
    var hl = (plain[0] << 8) + plain[1];
    var meta = JSON.parse(fromUtf8(plain.subarray(2, 2 + hl)));
    return { meta: meta, content: plain.subarray(2 + hl) };
  }

  async function lock(input) {
    if (!isObj(input)) return fail('NO_INPUT', 'Give { passphrase, text } or { passphrase, bytes, name }.');
    var pass = input.passphrase;
    if (typeof pass !== 'string' || !pass.length) return fail('NO_PASS', 'A passphrase is required.');
    var st = passStrength(pass);
    if (!st.ok && !input.allowWeak) return fail('WEAK_PASS', 'That passphrase is ' + st.label + ' (about ' + st.bits + ' bits). Use four or more random words, or set allowWeak.');
    try {
      if (typeof input.text === 'string') {
        var sealed = await sealBytes(utf8(input.text), { kind: 'text', size: input.text.length }, pass);
        return { ok: true, armored: ARMOR + b64encode(sealed), passStrength: st, cipher: 'AES-256-GCM, PBKDF2-SHA256 ' + ITER + ' rounds' };
      }
      var bytes = toBytes(input.bytes);
      if (!bytes) return fail('NO_CONTENT', 'Give text, or file bytes (Uint8Array, ArrayBuffer or base64).');
      var out = await sealBytes(bytes, { kind: 'file', name: String(input.name || 'file'), type: String(input.type || ''), size: bytes.length }, pass);
      return { ok: true, fileName: String(input.name || 'file') + '.fgtlock', bytes: out, base64: input.wantBase64 ? b64encode(out) : undefined, size: out.length, passStrength: st, cipher: 'AES-256-GCM, PBKDF2-SHA256 ' + ITER + ' rounds' };
    } catch (e) { return fail('LOCK_FAILED', e.message); }
  }

  async function unlock(input) {
    if (!isObj(input)) return fail('NO_INPUT', 'Give { passphrase, armored } or { passphrase, bytes }.');
    if (typeof input.passphrase !== 'string') return fail('NO_PASS', 'A passphrase is required.');
    var data;
    if (typeof input.armored === 'string') {
      var a = input.armored.trim();
      if (a.indexOf(ARMOR) !== 0) return fail('NOT_LOCKED', 'Locked text starts with ' + ARMOR);
      data = b64decode(a.slice(ARMOR.length));
    } else data = toBytes(input.bytes);
    if (!data) return fail('NO_CONTENT', 'Nothing to unlock.');
    try {
      var r = await openBytes(data, input.passphrase);
      if (r.meta.kind === 'text') return { ok: true, kind: 'text', text: fromUtf8(r.content) };
      return { ok: true, kind: 'file', name: r.meta.name, type: r.meta.type, bytes: r.content, size: r.content.length, base64: input.wantBase64 ? b64encode(r.content) : undefined };
    } catch (e) { return fail(e.code || 'UNLOCK_FAILED', e.message); }
  }

  // ------------------------------------------------------- 3. photo cleaner
  function u16(b, o, le) { return le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]; }
  function u32(b, o, le) { return le ? ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 16777216) : (b[o] * 16777216 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3])); }

  function readExif(seg) {
    // seg = APP1 payload starting with "Exif\0\0"
    var t = seg.subarray(6); var info = {};
    if (t.length < 8) return info;
    var le = t[0] === 0x49; if (!le && t[0] !== 0x4d) return info;
    var TYPES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
    function ifd(off, names, depth) {
      if (depth > 3 || off + 2 > t.length) return {};
      var n = u16(t, off, le); var res = {};
      for (var i = 0; i < n && off + 2 + i * 12 + 12 <= t.length; i++) {
        var e = off + 2 + i * 12; var tag = u16(t, e, le); var type = u16(t, e + 2, le); var cnt = u32(t, e + 4, le);
        var sz = (TYPES[type] || 1) * cnt; var vo = sz > 4 ? u32(t, e + 8, le) : e + 8;
        if (vo + sz > t.length) continue;
        var name = names[tag]; if (!name) continue;
        var val;
        if (type === 2) val = fromUtf8(t.subarray(vo, vo + cnt)).replace(/\0+$/, '').trim();
        else if (type === 3) val = u16(t, vo, le);
        else if (type === 4) val = u32(t, vo, le);
        else if (type === 5) { val = []; for (var k = 0; k < cnt && k < 4; k++) { var d = u32(t, vo + k * 8 + 4, le); val.push(d ? u32(t, vo + k * 8, le) / d : 0); } }
        else if (type === 1 || type === 7) val = t[vo];
        res[name] = val;
      }
      return res;
    }
    var IFD0 = { 0x010F: 'make', 0x0110: 'model', 0x0112: 'orientation', 0x0131: 'software', 0x0132: 'dateTime', 0x013B: 'artist', 0x8298: 'copyright', 0x8769: '_exif', 0x8825: '_gps' };
    var r0 = ifd(u32(t, 4, le), IFD0, 0);
    Object.keys(r0).forEach(function (k) { if (k[0] !== '_') info[k] = r0[k]; });
    if (r0._exif) {
      var ex = ifd(r0._exif, { 0x9003: 'dateTaken', 0xA431: 'cameraSerial', 0xA434: 'lens', 0xA430: 'ownerName', 0x9010: 'timeZone' }, 1);
      Object.keys(ex).forEach(function (k) { info[k] = ex[k]; });
    }
    if (r0._gps) {
      var g = ifd(r0._gps, { 1: 'latRef', 2: 'lat', 3: 'lonRef', 4: 'lon', 6: 'alt' }, 1);
      if (Array.isArray(g.lat) && Array.isArray(g.lon) && g.lat.length === 3 && g.lon.length === 3) {
        var lat = g.lat[0] + g.lat[1] / 60 + g.lat[2] / 3600; var lon = g.lon[0] + g.lon[1] / 60 + g.lon[2] / 3600;
        if (String(g.latRef).toUpperCase() === 'S') lat = -lat;
        if (String(g.lonRef).toUpperCase() === 'W') lon = -lon;
        if (lat || lon) info.gps = { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
      }
      if (typeof g.alt === 'object' && g.alt) info.altitudeM = Math.round(g.alt[0]);
    }
    return info;
  }

  function orientationApp1(o) {
    // Minimal little-endian EXIF with only the Orientation tag, so the photo still shows the right way up.
    var b = new Uint8Array(2 + 2 + 32); var i = 0;
    b[i++] = 0xFF; b[i++] = 0xE1; b[i++] = 0; b[i++] = 34;
    [0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 0x2A, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, o & 255, 0, 0, 0, 0, 0, 0, 0].forEach(function (v) { b[i++] = v; });
    return b;
  }

  function cleanJpeg(b) {
    var found = { exif: false, xmp: false, iptc: false, comment: false, other: [] }; var meta = {};
    var parts = [b.subarray(0, 2)]; var p = 2; var keptOrientation = null; var insertAt = 1;
    while (p + 4 <= b.length) {
      if (b[p] !== 0xFF) throw new Error('The JPEG structure is damaged at byte ' + p + '.');
      var mk = b[p + 1];
      if (mk === 0xFF) { p++; continue; }
      if (mk === 0xD8 || (mk >= 0xD0 && mk <= 0xD7) || mk === 0x01) { parts.push(b.subarray(p, p + 2)); p += 2; continue; }
      if (mk === 0xDA || mk === 0xD9) { parts.push(b.subarray(p)); p = b.length; break; }
      var len = (b[p + 2] << 8) | b[p + 3]; var seg = b.subarray(p, p + 2 + len); var pay = seg.subarray(4);
      if (p + 2 + len > b.length) throw new Error('The JPEG file is cut short.');
      var drop = false;
      if (mk === 0xE1) {
        drop = true;
        if (fromUtf8(pay.subarray(0, 4)) === 'Exif') { found.exif = true; try { var m = readExif(pay); Object.keys(m).forEach(function (k) { meta[k] = m[k]; }); } catch (e) { /* ignore unreadable EXIF */ } }
        else if (fromUtf8(pay.subarray(0, 28)).indexOf('http://ns.adobe.com/xap/') === 0) found.xmp = true;
        else found.other.push('APP1');
      } else if (mk === 0xED) { drop = true; found.iptc = true; }
      else if (mk === 0xFE) { drop = true; found.comment = true; }
      else if (mk >= 0xE3 && mk <= 0xEC || mk === 0xEF) { drop = true; found.other.push('APP' + (mk - 0xE0)); }
      // Kept: APP0 (JFIF), APP2 (colour profile), APP13? no; APP14 (Adobe colour), tables, frame headers.
      if (!drop) { parts.push(seg); if (mk === 0xE0) insertAt = parts.length; }
      p += 2 + len;
    }
    if (meta.orientation && meta.orientation !== 1 && meta.orientation <= 8) {
      keptOrientation = meta.orientation; parts.splice(insertAt, 0, orientationApp1(meta.orientation));
    }
    var total = parts.reduce(function (s, x) { return s + x.length; }, 0); var out = new Uint8Array(total); var o = 0;
    parts.forEach(function (x) { out.set(x, o); o += x.length; });
    return { out: out, found: found, meta: meta, keptOrientation: keptOrientation };
  }

  var CRC_T = null;
  function crc32(b) {
    if (!CRC_T) { CRC_T = new Int32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC_T[n] = c; } }
    var x = -1; for (var i = 0; i < b.length; i++) x = CRC_T[(x ^ b[i]) & 255] ^ (x >>> 8); return (x ^ -1) >>> 0;
  }

  function cleanPng(b) {
    var found = { text: [], exif: false, time: false }; var parts = [b.subarray(0, 8)]; var p = 8; var meta = {};
    while (p + 12 <= b.length) {
      var len = u32(b, p, false); var type = fromUtf8(b.subarray(p + 4, p + 8)); var end = p + 12 + len;
      if (end > b.length) throw new Error('The PNG file is cut short.');
      var drop = false;
      if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
        drop = true; var data = b.subarray(p + 8, p + 8 + len); var z = data.indexOf(0);
        var key = fromUtf8(data.subarray(0, z > 0 ? z : Math.min(len, 40)));
        found.text.push(key);
        if (type === 'tEXt' && z > 0) meta[key] = fromUtf8(data.subarray(z + 1, Math.min(len, z + 121)));
      } else if (type === 'eXIf') {
        drop = true; found.exif = true;
        try { var m = readExif(concat(utf8('Exif\0\0'), b.subarray(p + 8, p + 8 + len))); Object.keys(m).forEach(function (k) { meta[k] = m[k]; }); } catch (e) { /* unreadable */ }
      } else if (type === 'tIME') { drop = true; found.time = true; }
      if (!drop) parts.push(b.subarray(p, end));
      p = end; if (type === 'IEND') break;
    }
    var total = parts.reduce(function (s, x) { return s + x.length; }, 0); var out = new Uint8Array(total); var o = 0;
    parts.forEach(function (x) { out.set(x, o); o += x.length; });
    return { out: out, found: found, meta: meta };
  }
  function concat(a, b) { var o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }

  function cleanPhoto(input) {
    var bytes = toBytes(isObj(input) ? input.bytes : input);
    if (!bytes || bytes.length < 8) return fail('NO_IMAGE', 'Give the photo as { bytes } (Uint8Array, ArrayBuffer or base64).');
    var name = isObj(input) && input.name ? String(input.name) : 'photo';
    try {
      var r, fmt;
      if (bytes[0] === 0xFF && bytes[1] === 0xD8) { fmt = 'jpeg'; r = cleanJpeg(bytes); }
      else if (bytes[0] === 0x89 && fromUtf8(bytes.subarray(1, 4)) === 'PNG') { fmt = 'png'; r = cleanPng(bytes); }
      else return fail('UNSUPPORTED', 'Only JPEG and PNG can be cleaned here. HEIC and WebP photos: export as JPEG first (on iPhone, Settings > Camera > Formats > Most Compatible).');
      var m = r.meta; var risks = [];
      if (m.gps) risks.push('Exact location where it was taken (' + m.gps.lat + ', ' + m.gps.lon + ')');
      if (m.dateTaken || m.dateTime) risks.push('Date and time taken: ' + (m.dateTaken || m.dateTime));
      if (m.make || m.model) risks.push('Camera or phone: ' + [m.make, m.model].filter(Boolean).join(' '));
      if (m.cameraSerial) risks.push('Camera serial number');
      if (m.ownerName || m.artist) risks.push('Owner name: ' + (m.ownerName || m.artist));
      if (m.software) risks.push('Editing software: ' + m.software);
      if (fmt === 'jpeg' && r.found.xmp) risks.push('XMP editing history');
      if (fmt === 'jpeg' && r.found.iptc) risks.push('IPTC captions or keywords');
      if (fmt === 'jpeg' && r.found.comment) risks.push('Hidden comment');
      if (fmt === 'png' && r.found.text.length) risks.push('Text notes: ' + r.found.text.join(', '));
      var dot = name.lastIndexOf('.');
      return {
        ok: true, format: fmt, name: (dot > 0 ? name.slice(0, dot) : name) + '-clean' + (dot > 0 ? name.slice(dot) : (fmt === 'png' ? '.png' : '.jpg')),
        removed: risks, hadLocation: !!m.gps, metadata: m, keptOrientation: r.keptOrientation || null,
        sizeBefore: bytes.length, sizeAfter: r.out.length, bytes: r.out, base64: isObj(input) && input.wantBase64 ? b64encode(r.out) : undefined,
        note: 'Pixels are copied untouched (no re-compression).' + (r.keptOrientation ? ' Only the rotation flag was kept so the photo stays upright.' : '')
      };
    } catch (e) { return fail('BAD_IMAGE', e.message); }
  }

  // ------------------------------------------------------- 4. fingerprint
  async function fingerprint(input) {
    var bytes = isObj(input) ? (typeof input.text === 'string' ? utf8(input.text) : toBytes(input.bytes)) : (typeof input === 'string' ? utf8(input) : toBytes(input));
    if (!bytes) return fail('NO_CONTENT', 'Give { bytes } or { text }.');
    try {
      var d = await getCrypto().subtle.digest('SHA-256', bytes);
      var hex = toHex(d); var res = { ok: true, sha256: hex, size: bytes.length };
      if (isObj(input) && input.expected) {
        var exp = String(input.expected).toLowerCase().replace(/[^0-9a-f]/g, '');
        res.expected = exp; res.match = exp === hex;
        res.verdict = res.match ? 'Match: the file is exactly the one the publisher listed.' : exp.length !== 64 ? 'The expected value is not a SHA-256 hash (64 hex characters).' : 'NO MATCH: the file is different from what the publisher listed. Do not open or install it.';
      }
      return res;
    } catch (e) { return fail('HASH_FAILED', e.message); }
  }

  var api = {
    _helpers: { luhn: luhn, ibanOk: ibanOk, abaOk: abaOk, passStrength: passStrength, crc32: crc32, readExif: readExif, CATS: CATS },
    'fgt.protect.leak-scanner': { id: 'fgt.protect.leak-scanner', run: scanText },
    'fgt.protect.passphrase-lock': { id: 'fgt.protect.passphrase-lock', run: lock, async: true },
    'fgt.protect.passphrase-unlock': { id: 'fgt.protect.passphrase-unlock', run: unlock, async: true },
    'fgt.protect.photo-cleaner': { id: 'fgt.protect.photo-cleaner', run: cleanPhoto },
    'fgt.protect.file-fingerprint': { id: 'fgt.protect.file-fingerprint', run: fingerprint, async: true }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.FinisterTools = root.FinisterTools || {}; Object.keys(api).forEach(function (k) { if (k !== '_helpers') root.FinisterTools[k] = api[k]; }); root.FinisterProtect = api; }
})(typeof window !== 'undefined' ? window : globalThis);
