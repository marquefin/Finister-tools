// Finister Protector engine: guards your accounts and identity against takeover.
// Runs in the browser (window.FinisterTools) and in Node (module.exports) for tests.
// Only the breach check talks to the network, and only when called: it sends the first
// 5 characters of a SHA-1 hash to the Pwned Passwords range service (k-anonymity), never the password.
(function (root) {
  'use strict';

  function isObj(x) { return x && typeof x === 'object' && !Array.isArray(x); }
  function fail(code, message) { return { ok: false, errors: [{ code: code, message: message }] }; }
  var SEV_RANK = { none: 0, info: 0, low: 1, medium: 2, high: 3, critical: 4 };
  function worstOf(list) { var w = 'none'; list.forEach(function (f) { if (SEV_RANK[f.severity] > SEV_RANK[w]) w = f.severity; }); return w; }

  // ------------------------------------------------------------ punycode (RFC 3492 decode)
  function punyDecode(input) {
    var base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700;
    function adapt(delta, num, first) {
      delta = first ? Math.floor(delta / damp) : delta >> 1;
      delta += Math.floor(delta / num);
      var k = 0;
      while (delta > ((base - tMin) * tMax) >> 1) { delta = Math.floor(delta / (base - tMin)); k += base; }
      return k + Math.floor((base - tMin + 1) * delta / (delta + skew));
    }
    var out = [], i = 0, n = 128, bias = 72, b = input.lastIndexOf('-');
    if (b < 0) b = 0;
    for (var j = 0; j < b; j++) out.push(input.charCodeAt(j));
    for (var idx = b > 0 ? b + 1 : 0; idx < input.length;) {
      var oldi = i, w = 1;
      for (var k = base; ; k += base) {
        if (idx >= input.length) throw new Error('bad punycode');
        var cp = input.charCodeAt(idx++);
        var digit = cp - 48 < 10 ? cp - 22 : cp - 65 < 26 ? cp - 65 : cp - 97 < 26 ? cp - 97 : base;
        if (digit >= base) throw new Error('bad punycode');
        i += digit * w;
        var t = k <= bias ? tMin : (k >= bias + tMax ? tMax : k - bias);
        if (digit < t) break;
        w *= base - t;
      }
      var len = out.length + 1;
      bias = adapt(i - oldi, len, oldi === 0);
      n += Math.floor(i / len); i %= len;
      out.splice(i++, 0, n);
    }
    return String.fromCodePoint.apply(null, out);
  }
  function unicodeHost(host) {
    return host.split('.').map(function (l) { if (/^xn--/i.test(l)) { try { return punyDecode(l.slice(4).toLowerCase()); } catch (e) { return l; } } return l; }).join('.');
  }

  // ------------------------------------------------------------ scripts and look-alikes
  function scriptOf(cp) {
    if ((cp >= 0x30 && cp <= 0x39) || cp === 0x2d || cp === 0x5f) return 'common';
    if ((cp >= 0x61 && cp <= 0x7a) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0xc0 && cp <= 0x24f) || (cp >= 0x1e00 && cp <= 0x1eff)) return 'latin';
    if (cp >= 0x400 && cp <= 0x52f) return 'cyrillic';
    if (cp >= 0x370 && cp <= 0x3ff) return 'greek';
    if (cp >= 0x530 && cp <= 0x58f) return 'armenian';
    if (cp >= 0x13a0 && cp <= 0x13ff) return 'cherokee';
    if (cp >= 0x590 && cp <= 0x5ff) return 'hebrew';
    if (cp >= 0x600 && cp <= 0x6ff) return 'arabic';
    if (cp >= 0x4e00 && cp <= 0x9fff) return 'han';
    if (cp >= 0x3040 && cp <= 0x30ff) return 'kana';
    if (cp >= 0xac00 && cp <= 0xd7af) return 'hangul';
    if (cp >= 0xff00 && cp <= 0xffef) return 'fullwidth';
    return 'other';
  }
  function scriptsIn(label) {
    var s = {}; Array.from(label).forEach(function (ch) { var sc = scriptOf(ch.codePointAt(0)); if (sc !== 'common') s[sc] = true; });
    return Object.keys(s);
  }
  // Characters that look like Latin letters (Unicode confusables, the common ones used in phishing).
  var CONF = {
    'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd', 'һ': 'h', 'ӏ': 'l', 'ԛ': 'q', 'ԝ': 'w', 'ɡ': 'g', 'ⅼ': 'l', 'ı': 'i', 'ꞵ': 'b',
    'ο': 'o', 'α': 'a', 'ν': 'v', 'ρ': 'p', 'τ': 't', 'ι': 'i', 'κ': 'k', 'υ': 'u', 'χ': 'x', 'ε': 'e', 'β': 'b',
    'ⅰ': 'i', 'ℓ': 'l', 'ｏ': 'o', 'ａ': 'a', 'ｅ': 'e'
  };
  // A "skeleton" that makes visually similar spellings equal: paypa1, раураl and PayPaI all give "paypal".
  function skeleton(s) {
    var t = Array.from(String(s).normalize('NFKD')).map(function (ch) { return CONF[ch] || ch; }).join('');
    t = t.replace(/[̀-ͯ]/g, '').toLowerCase();
    t = t.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/cl/g, 'd');
    t = t.replace(/[1!|]/g, 'l').replace(/i/g, 'l').replace(/0/g, 'o').replace(/5/g, 's').replace(/3/g, 'e').replace(/\$/g, 's');
    return t;
  }
  function editDistance(a, b) { // Damerau-Levenshtein (optimal string alignment)
    var d = []; for (var i = 0; i <= a.length; i++) { d[i] = [i]; }
    for (var j = 1; j <= b.length; j++) d[0][j] = j;
    for (i = 1; i <= a.length; i++) for (j = 1; j <= b.length; j++) {
      var c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[a.length][b.length];
  }

  // Brands people impersonate, with the domains that really belong to them.
  var BRANDS = {
    finister: { name: 'Finister', domains: ['finister.app', 'marquefin.github.io'] },
    paypal: { name: 'PayPal', domains: ['paypal.com', 'paypal.me', 'paypalobjects.com'] },
    apple: { name: 'Apple', domains: ['apple.com', 'icloud.com', 'me.com'] },
    icloud: { name: 'iCloud', domains: ['icloud.com', 'apple.com'] },
    google: { name: 'Google', domains: ['google.com', 'gmail.com', 'youtube.com', 'googleusercontent.com', 'g.co'] },
    gmail: { name: 'Gmail', domains: ['gmail.com', 'google.com'] },
    microsoft: { name: 'Microsoft', domains: ['microsoft.com', 'live.com', 'outlook.com', 'office.com', 'microsoftonline.com', 'hotmail.com', 'microsoft365.com', 'sharepoint.com', 'xbox.com', 'bing.com'] },
    outlook: { name: 'Outlook', domains: ['outlook.com', 'live.com', 'office.com', 'microsoft.com'] },
    office365: { name: 'Microsoft 365', domains: ['office.com', 'microsoft.com', 'microsoftonline.com'] },
    hotmail: { name: 'Hotmail', domains: ['hotmail.com', 'live.com', 'outlook.com'] },
    amazon: { name: 'Amazon', domains: ['amazon.com', 'amazon.co.uk', 'amazon.ca', 'amazonaws.com', 'amazon.de'] },
    netflix: { name: 'Netflix', domains: ['netflix.com'] },
    facebook: { name: 'Facebook', domains: ['facebook.com', 'fb.com', 'meta.com', 'messenger.com'] },
    instagram: { name: 'Instagram', domains: ['instagram.com'] },
    linkedin: { name: 'LinkedIn', domains: ['linkedin.com', 'lnkd.in'] },
    chase: { name: 'Chase', domains: ['chase.com', 'jpmorganchase.com'] },
    wellsfargo: { name: 'Wells Fargo', domains: ['wellsfargo.com'] },
    bankofamerica: { name: 'Bank of America', domains: ['bankofamerica.com', 'bofa.com'] },
    citibank: { name: 'Citibank', domains: ['citi.com', 'citibank.com'] },
    capitalone: { name: 'Capital One', domains: ['capitalone.com'] },
    usbank: { name: 'U.S. Bank', domains: ['usbank.com'] },
    navyfederal: { name: 'Navy Federal', domains: ['navyfederal.org'] },
    usaa: { name: 'USAA', domains: ['usaa.com'] },
    coinbase: { name: 'Coinbase', domains: ['coinbase.com'] },
    binance: { name: 'Binance', domains: ['binance.com', 'binance.us'] },
    venmo: { name: 'Venmo', domains: ['venmo.com'] },
    zelle: { name: 'Zelle', domains: ['zellepay.com'] },
    cashapp: { name: 'Cash App', domains: ['cash.app', 'squareup.com'] },
    docusign: { name: 'DocuSign', domains: ['docusign.com', 'docusign.net'] },
    dropbox: { name: 'Dropbox', domains: ['dropbox.com'] },
    godaddy: { name: 'GoDaddy', domains: ['godaddy.com'] },
    github: { name: 'GitHub', domains: ['github.com', 'githubusercontent.com'] },
    usps: { name: 'USPS', domains: ['usps.com'] },
    fedex: { name: 'FedEx', domains: ['fedex.com'] },
    ups: { name: 'UPS', domains: ['ups.com'] },
    dhl: { name: 'DHL', domains: ['dhl.com'] },
    irs: { name: 'IRS', domains: ['irs.gov'] },
    socialsecurity: { name: 'Social Security', domains: ['ssa.gov'] },
    medicare: { name: 'Medicare', domains: ['medicare.gov'] },
    zurich: { name: 'Zurich', domains: ['zurich.com', 'zurichna.com'] },
    walmart: { name: 'Walmart', domains: ['walmart.com'] },
    costco: { name: 'Costco', domains: ['costco.com'] },
    ebay: { name: 'eBay', domains: ['ebay.com'] },
    steam: { name: 'Steam', domains: ['steampowered.com', 'steamcommunity.com'] }
  };
  var BAIT = ['login', 'log-in', 'signin', 'sign-in', 'secure', 'security', 'verify', 'verification', 'account', 'update', 'billing', 'support', 'help', 'service', 'alert', 'confirm', 'recovery', 'unlock', 'wallet', 'auth', 'reset', 'refund', 'claim', 'helpdesk', 'online', 'customer', 'delivery', 'redelivery', 'track', 'tracking', 'parcel', 'package', 'invoice', 'payment', 'pay', 'prize', 'gift', 'bonus', 'reward', 'locked', 'suspended'];
  // Real words and real companies one letter from a brand name; not treated as typo traps.
  var REAL_WORDS = ['finance', 'goggle', 'stream', 'amazed', 'docusig'];
  var GOV_WORDS = ['irs', 'ssa', 'medicare', 'uscis', 'dmv', 'treasury', 'socialsecurity', 'fbi', 'ftc', 'unemployment', 'stimulus'];
  var SHORTENERS = ['bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly', 'rebrand.ly', 'cutt.ly', 'shorturl.at', 'rb.gy', 't.ly', 'tiny.cc', 'bl.ink', 'lnkd.in', 's.id', 'v.gd', 'qrco.de', 'bit.do', 'shorte.st', 'adf.ly', 'tr.ee', 'linktr.ee'];
  var RISKY_TLDS = ['zip', 'mov', 'xyz', 'top', 'click', 'tk', 'ml', 'ga', 'cf', 'gq', 'work', 'support', 'rest', 'quest', 'cam', 'icu', 'buzz', 'cyou', 'sbs', 'lol', 'monster', 'country', 'kim', 'loan', 'win', 'bid', 'date', 'review', 'party'];
  var FREE_HOSTS = ['github.io', 'gitlab.io', 'netlify.app', 'vercel.app', 'pages.dev', 'workers.dev', 'web.app', 'firebaseapp.com', 'herokuapp.com', 'blogspot.com', 'azurewebsites.net', 'cloudfront.net', 'wixsite.com', 'weebly.com', 'square.site', 'myshopify.com', 'ngrok-free.app', 'ngrok.io', 'repl.co', 'glitch.me', 'duckdns.org', 'webflow.io', 'framer.website', 'sites.google.com', 'r2.dev', 'onrender.com', 'translate.goog', 'ipfs.io', 'carrd.co', 'godaddysites.com', 'wordpress.com', '000webhostapp.com'];
  var MULTI_SUFFIX = ['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'co.in', 'com.br', 'com.mx', 'co.za', 'com.cn', 'com.tr', 'com.ar', 'co.kr', 'com.sg', 'com.ng', 'co.il'];
  var ORG_WORDS = ['support', 'team', 'security', 'service', 'services', 'billing', 'account', 'accounts', 'alert', 'alerts', 'notification', 'notifications', 'bank', 'customer', 'help', 'helpdesk', 'official', 'online', 'department', 'center', 'centre', 'noreply', 'admin', 'inc', 'llc', 'corp', 'payments', 'verification', 'fraud'];
  var PERSON_NAMES = ['chase', 'zurich', 'apple', 'steam'];
  var FREE_MAIL = ['gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'aol.com', 'icloud.com', 'me.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com', 'zoho.com', 'yandex.com', 'tutanota.com'];

  function registrable(host) {
    host = String(host || '').toLowerCase().replace(/\.$/, '');
    var parts = host.split('.');
    if (parts.length <= 2) return host;
    var last2 = parts.slice(-2).join('.'), last3 = parts.slice(-3).join('.');
    if (FREE_HOSTS.indexOf(last3) >= 0 && parts.length >= 4) return parts.slice(-4).join('.');
    if (FREE_HOSTS.indexOf(last2) >= 0 || MULTI_SUFFIX.indexOf(last2) >= 0) return last3;
    return last2;
  }
  function freeHostOf(host) {
    host = String(host || '').toLowerCase();
    for (var i = 0; i < FREE_HOSTS.length; i++) { var f = FREE_HOSTS[i]; if (host === f || host.slice(-(f.length + 1)) === '.' + f) return f; }
    return null;
  }
  function brandOwns(brandKey, reg) { return BRANDS[brandKey].domains.indexOf(reg) >= 0; }
  function officialBrandOf(reg) { for (var k in BRANDS) if (brandOwns(k, reg)) return k; return null; }
  function hostMatches(host, domain) { return host === domain || host.slice(-(domain.length + 1)) === '.' + domain; }

  // Looks for a brand inside a label: exact look-alike, one-letter typo, or brand plus bait words.
  function brandHits(label, reg, extraTrusted) {
    var hits = [];
    var sk = skeleton(label);
    var tokens = label.toLowerCase().split(/[-_.0-9]+/).filter(Boolean);
    var tokSk = tokens.map(skeleton);
    var all = {};
    Object.keys(BRANDS).forEach(function (k) { all[k] = BRANDS[k]; });
    (extraTrusted || []).forEach(function (d) { var main = registrable(d).split('.')[0]; if (main && !all[main]) all[main] = { name: d, domains: [registrable(d)] }; });
    Object.keys(all).forEach(function (k) {
      var b = all[k]; if (b.domains.indexOf(reg) >= 0) return;
      var bs = skeleton(k);
      if (sk === bs && label.toLowerCase() !== k) hits.push({ brand: b.name, how: 'lookalike', domains: b.domains });
      else if (sk === bs) hits.push({ brand: b.name, how: 'exact-name-wrong-domain', domains: b.domains });
      else if (bs.length >= 6 && REAL_WORDS.indexOf(label.toLowerCase()) < 0 && Math.abs(sk.length - bs.length) <= 1 && editDistance(sk, bs) === 1) hits.push({ brand: b.name, how: 'typo', domains: b.domains });
      else if (tokSk.indexOf(bs) >= 0 && tokens.length > 1) hits.push({ brand: b.name, how: 'brand-plus-words', bait: tokens.some(function (t) { return BAIT.indexOf(t) >= 0; }), domains: b.domains });
      else if (bs.length >= 4 && sk.indexOf(bs) >= 0) {
        var rest = sk.replace(bs, '');
        if (BAIT.some(function (w) { return rest.indexOf(skeleton(w)) >= 0; })) hits.push({ brand: b.name, how: 'brand-plus-words', bait: true, domains: b.domains });
      }
    });
    return hits;
  }

  // ------------------------------------------------------------ 1. link check
  function normalizeLink(s) {
    var t = String(s || '').trim().replace(/^[<("'\[]+|[>)"'\],.;]+$/g, '');
    t = t.replace(/^hxxp/i, 'http').replace(/\[\.\]|\(\.\)|\{\.\}/g, '.').replace(/\[:\]/g, ':');
    var noScheme = !/^[a-z][a-z0-9+.-]*:/i.test(t);
    if (noScheme) t = 'http://' + t;
    return { text: t, noScheme: noScheme };
  }
  function extractLinks(text) {
    var re = /\b(?:(?:https?|hxxps?):\/\/|www\.)[^\s<>"'`]+|\b[a-z0-9][a-z0-9-]*(?:\[?\.\]?[a-z0-9-]+)*\[?\.\]?(?:com|net|org|io|app|gov|co|us|info|biz|me|xyz|top|click|zip|mov|ly|gl|link|online|site|shop|store|live)\/[^\s<>"'`]*/gi;
    var out = [], m, seen = {};
    while ((m = re.exec(String(text || '')))) { var v = m[0].replace(/[).,;:!?'"\]]+$/, ''); if (!seen[v]) { seen[v] = 1; out.push(v); } }
    return out;
  }
  var REDIRECT_KEYS = ['url', 'u', 'redirect', 'redirect_uri', 'redirecturl', 'redir', 'next', 'goto', 'dest', 'destination', 'continue', 'target', 'link', 'q', 'returnurl', 'return', 'r', 'to', 'out', 'view'];

  function checkLink(raw, opts, depth) {
    opts = opts || {}; depth = depth || 0;
    var trusted = (opts.trusted || []).map(function (d) { return String(d).toLowerCase().trim(); }).filter(Boolean);
    var n = normalizeLink(raw), u;
    var findings = [];
    function add(sev, code, msg) { findings.push({ severity: sev, code: code, message: msg }); }
    if (/^(javascript|data|vbscript|file):/i.test(n.text)) {
      add('critical', 'script_scheme', 'This is not a web address: it runs code or opens a file on your device.');
      return { ok: true, input: raw, verdict: 'danger', worst: 'critical', findings: findings, advice: 'Do not open it.' };
    }
    try { u = new URL(n.text); } catch (e) { return fail('BAD_URL', 'That does not look like a web address.'); }
    if (!/^https?:$/.test(u.protocol)) add('medium', 'odd_scheme', 'It opens with "' + u.protocol + '", not a normal web page.');
    var host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    var shown = unicodeHost(host);
    var reg = registrable(host);
    var regLabel = reg.split('.')[0];
    var tld = host.split('.').pop();
    var res = { ok: true, input: raw, url: u.href, host: host, hostShown: shown, site: reg, official: null };

    if (u.username || u.password || /^[^/]*@/.test(n.text.replace(/^[a-z]+:\/\//i, ''))) add('critical', 'userinfo', 'Everything before the "@" is decoration. The real site is ' + host + '.');
    var ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host), ipv6 = host.indexOf(':') >= 0;
    if (ipv4 || ipv6) add('high', 'ip_host', 'It goes to a bare internet address (' + host + ') instead of a named site. Real companies almost never send links like this.');
    var rawHost = n.text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[\/?#]/)[0].split('@').pop().replace(/:\d+$/, '');
    if (/^(0x[0-9a-f]+|\d{8,10})$/i.test(rawHost) || /(^|\.)0x[0-9a-f]+(\.|$)/i.test(rawHost) || /(^|\.)0\d+(\.|$)/.test(rawHost)) add('critical', 'disguised_ip', 'The address is a disguised number. This is a trick to hide where it goes.');

    // International characters and look-alikes
    var labels = shown.split('.');
    var mixed = false, nonLatin = false;
    labels.forEach(function (l) { var sc = scriptsIn(l); if (sc.length > 1) mixed = true; if (sc.length === 1 && sc[0] !== 'latin') nonLatin = true; });
    if (host.indexOf('xn--') >= 0) {
      if (mixed) add('critical', 'mixed_script', 'The name mixes alphabets (' + shown + '). That is how fake sites copy a real name letter for letter.');
      else if (nonLatin && /^[a-z0-9.-]+$/.test(Array.from(shown).map(function (c) { return CONF[c] || c; }).join(''))) add('critical', 'whole_script_lookalike', 'Every letter in "' + shown + '" is a foreign character that looks like an English letter.');
      else add('low', 'international', 'The name uses international characters: ' + shown + '.');
    }

    var off = officialBrandOf(reg);
    trusted.forEach(function (t) { if (reg === registrable(t) || hostMatches(host, t)) off = off || 'trusted'; });
    if (off) res.official = off === 'trusted' ? 'one of your trusted sites' : BRANDS[off].name;

    if (!off) {
      var hits = brandHits(regLabel, reg, trusted);
      if (labels.length && shown !== host) hits = hits.concat(brandHits(unicodeHost(regLabel), reg, trusted));
      var seen = {};
      hits.forEach(function (h) {
        if (seen[h.brand]) return; seen[h.brand] = 1;
        var real = h.domains[0];
        if (h.how === 'lookalike') add('critical', 'lookalike', 'Made to look like ' + h.brand + ' (' + real + ') but it is a different site: ' + reg + '.');
        else if (h.how === 'exact-name-wrong-domain') add('high', 'brand_wrong_ending', 'Uses the name ' + h.brand + ' with a different ending. ' + h.brand + "'s real site is " + real + '.');
        else if (h.how === 'typo') add('high', 'typosquat', 'One letter away from ' + h.brand + ' (' + real + '). If you meant ' + h.brand + ', this is not it: fake sites register misspellings on purpose.');
        else add(h.bait ? 'high' : 'medium', 'brand_words', 'Uses the name ' + h.brand + (h.bait ? ' with sign-in or account words' : ' with extra words') + ', but it is not ' + real + '.');
      });
      // brand in a subdomain: paypal.com.secure-check.xyz
      var sub = host.slice(0, Math.max(0, host.length - reg.length - 1));
      if (sub) {
        Object.keys(BRANDS).forEach(function (k) {
          if (seen[BRANDS[k].name]) return;
          var subTok = sub.split(/[-_.]+/).map(skeleton);
          if (subTok.indexOf(skeleton(k)) >= 0 || BRANDS[k].domains.some(function (d) { return sub.indexOf(d) >= 0; })) {
            seen[BRANDS[k].name] = 1;
            add('high', 'brand_in_subdomain', 'Puts "' + BRANDS[k].name + '" at the front, but the site that really owns it is ' + reg + '.');
          }
        });
      }
      var pathText = (u.pathname + ' ' + u.search).toLowerCase();
      Object.keys(BRANDS).forEach(function (k) {
        if (seen[BRANDS[k].name] || k.length < 5) return;
        if (pathText.indexOf(k) >= 0 && BAIT.some(function (w) { return pathText.indexOf(w) >= 0; })) { seen[BRANDS[k].name] = 1; add('medium', 'brand_in_path', 'Mentions ' + BRANDS[k].name + ' in a sign-in style path on ' + reg + ', which is not ' + BRANDS[k].name + '.'); }
      });
      if (tld !== 'gov' && tld !== 'mil') {
        var hostToks = host.split(/[-_.]+/);
        GOV_WORDS.forEach(function (g) { if (hostToks.indexOf(g) >= 0) add('high', 'fake_gov', 'Mentions "' + g.toUpperCase() + '" but is not a .gov site. US government sites end in .gov.'); });
      }
    }

    var fh = freeHostOf(host);
    if (fh && !off) add(findings.length ? 'medium' : 'low', 'free_host', 'Hosted on ' + fh + ', where anyone can make a page for free. Judge it by who sent it, not the name.');
    if (SHORTENERS.indexOf(host) >= 0 || SHORTENERS.indexOf(reg) >= 0) add('medium', 'shortener', 'A link shortener (' + reg + ') hides the real destination. Ask the sender for the full address, or skip it.');
    if (RISKY_TLDS.indexOf(tld) >= 0) {
      var baitName = regLabel.split(/[-_]+/).some(function (t) { return BAIT.indexOf(t) >= 0; });
      add(findings.length || baitName ? 'medium' : 'low', 'risky_ending', 'Ends in ".' + tld + '", a cheap ending that scam sites use a lot' + (baitName ? ', and its name uses payment or account words' : '') + '.');
    }
    if (u.protocol === 'http:' && !ipv4 && !off) add('low', 'no_https', 'Not encrypted (http, not https). Never type a password or card number on it.');
    if (u.port && ['80', '443', ''].indexOf(u.port) < 0) add('low', 'odd_port', 'Uses an unusual port (' + u.port + ').');
    if (labels.length > 5) add('low', 'deep_subdomains', 'Has an unusually long chain of names (' + labels.length + ' parts), often used to bury the real site.');
    if ((regLabel.match(/-/g) || []).length >= 3) add('low', 'many_hyphens', 'The site name has many hyphens, common in throwaway scam domains.');
    if (/%[0-9a-f]{2}/i.test(host)) add('high', 'encoded_host', 'The site name is percent-encoded to hide what it says.');

    // Links hidden inside the link
    var embedded = [];
    u.searchParams.forEach(function (v, k) {
      if (REDIRECT_KEYS.indexOf(k.toLowerCase()) >= 0 && /^(https?:\/\/|\/\/|www\.)/i.test(v)) embedded.push(v);
    });
    if (embedded.length && depth < 2) {
      res.embedded = embedded.map(function (e) { return checkLink(e, opts, depth + 1); }).filter(function (r) { return r.ok; });
      res.embedded.forEach(function (r) {
        add(SEV_RANK[r.worst] >= 3 ? r.worst : 'medium', 'redirect', 'Forwards you on to ' + r.site + '.' + (SEV_RANK[r.worst] >= 3 ? ' That destination looks dangerous.' : ''));
      });
    }

    if (off && off !== 'trusted' && !findings.some(function (f) { return SEV_RANK[f.severity] >= 3; })) findings.unshift({ severity: 'info', code: 'official', message: 'This is ' + res.official + "'s real site (" + reg + ').' });
    if (off === 'trusted') findings.unshift({ severity: 'info', code: 'trusted', message: 'This is one of your trusted sites (' + reg + ').' });

    if (findings.filter(function (f) { return f.severity === 'medium'; }).length >= 2 && !findings.some(function (f) { return SEV_RANK[f.severity] >= 3; })) add('high', 'stacked_signs', 'Several warning signs together. Real company links rarely have more than one.');
    var worst = worstOf(findings);
    res.findings = findings; res.worst = worst;
    res.verdict = SEV_RANK[worst] >= 3 ? 'danger' : SEV_RANK[worst] === 2 ? 'caution' : 'looks-ok';
    res.advice = res.verdict === 'danger' ? 'Do not click it, sign in, or pay. If it claims to be a company, go to that company by typing its address yourself or using its app.'
      : res.verdict === 'caution' ? 'Be careful. Open it only if you expected it from someone you know, and never sign in from it.'
      : 'No warning signs in the address itself. That does not prove the page is safe: only sign in on sites you reached yourself.';
    return res;
  }
  function linkTool(input) {
    if (typeof input === 'string') input = { url: input };
    if (!isObj(input)) return fail('BAD_INPUT', 'Give { url } or { text }.');
    if (typeof input.text === 'string' && !input.url) {
      var links = extractLinks(input.text);
      if (!links.length) return { ok: true, count: 0, links: [], worst: 'none', verdict: 'none', advice: 'No links found in that text.' };
      var rs = links.map(function (l) { return checkLink(l, input); }).filter(function (r) { return r.ok; });
      var w = worstOf(rs.map(function (r) { return { severity: r.worst }; }));
      return { ok: true, count: rs.length, links: rs, worst: w, verdict: SEV_RANK[w] >= 3 ? 'danger' : SEV_RANK[w] === 2 ? 'caution' : 'looks-ok' };
    }
    if (typeof input.url !== 'string' || !input.url.trim()) return fail('NO_URL', 'Give a link to check.');
    return checkLink(input.url, input);
  }

  // ------------------------------------------------------------ 2. email header check
  function decodeWords(s) {
    return String(s).replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, function (m, cs, enc, txt) {
      try {
        var bytes;
        if (enc.toLowerCase() === 'b') { var bin = typeof atob === 'function' ? atob(txt) : Buffer.from(txt, 'base64').toString('binary'); bytes = Uint8Array.from(bin, function (c) { return c.charCodeAt(0); }); }
        else { var q = txt.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, function (x, h) { return String.fromCharCode(parseInt(h, 16)); }); bytes = Uint8Array.from(q, function (c) { return c.charCodeAt(0); }); }
        return new TextDecoder(cs.toLowerCase().replace('utf8', 'utf-8')).decode(bytes);
      } catch (e) { return m; }
    });
  }
  function parseHeaders(raw) {
    var lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');
    var hs = [], cur = null;
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];
      if (!l.trim()) { if (hs.length >= 3) break; else continue; }
      if (/^[ \t]/.test(l) && cur) { cur.value += ' ' + l.trim(); continue; }
      var m = /^([A-Za-z][A-Za-z0-9-]*):[ \t]?(.*)$/.exec(l);
      if (m) { cur = { name: m[1].toLowerCase(), value: m[2].trim() }; hs.push(cur); }
    }
    return hs;
  }
  function parseAddress(v) {
    v = decodeWords(v || '').trim();
    var m = /^(.*?)\s*<([^>]+)>\s*$/.exec(v);
    var name = '', addr = v;
    if (m) { name = m[1].replace(/^"|"$/g, '').replace(/\\"/g, '"').trim(); addr = m[2].trim(); }
    addr = addr.replace(/^mailto:/i, '').replace(/[<>]/g, '').trim().split(/[\s,]/)[0];
    var at = addr.lastIndexOf('@');
    return { name: name, address: addr.toLowerCase(), domain: at > 0 ? addr.slice(at + 1).toLowerCase().replace(/\.$/, '') : '' };
  }
  function parseAuthResults(v) {
    var body = String(v).replace(/\([^()]*\)/g, ' ');
    var segs = body.split(';').map(function (s) { return s.trim(); }).filter(Boolean);
    var out = { server: '', results: [] };
    segs.forEach(function (s, i) {
      var m = /^([a-z0-9-]+)\s*=\s*([a-z]+)(.*)$/i.exec(s);
      if (!m) { if (i === 0) out.server = s.split(/\s+/)[0]; return; }
      var props = {}; var pr = /([a-z0-9.-]+)\s*=\s*("[^"]*"|[^\s;]+)/gi, pm;
      while ((pm = pr.exec(m[3]))) props[pm[1].toLowerCase()] = pm[2].replace(/^"|"$/g, '');
      out.results.push({ method: m[1].toLowerCase(), result: m[2].toLowerCase(), props: props });
    });
    return out;
  }
  function headerCheck(input) {
    if (typeof input === 'string') input = { headers: input };
    if (!isObj(input) || typeof input.headers !== 'string' || !input.headers.trim()) return fail('NO_HEADERS', 'Paste the full headers ("Show original" in Gmail, "View message source" in Outlook).');
    var hs = parseHeaders(input.headers);
    function first(n) { for (var i = 0; i < hs.length; i++) if (hs[i].name === n) return hs[i].value; return null; }
    function all(n) { return hs.filter(function (h) { return h.name === n; }).map(function (h) { return h.value; }); }
    var fromV = first('from');
    if (!fromV) return fail('NO_FROM', 'No From line found. Paste the whole header block, starting at the top.');
    var mine = (input.myDomains || []).map(function (d) { return registrable(String(d).toLowerCase().trim()); }).filter(Boolean);
    var from = parseAddress(fromV);
    var replyTo = first('reply-to') ? parseAddress(first('reply-to')) : null;
    var retPath = first('return-path') ? parseAddress(first('return-path')) : null;
    var fromOrg = registrable(from.domain);
    var findings = [];
    function add(sev, code, msg) { findings.push({ severity: sev, code: code, message: msg }); }

    var arRaw = all('authentication-results');
    var arSrc = 'Authentication-Results';
    if (!arRaw.length) { arRaw = all('arc-authentication-results').map(function (v) { return v.replace(/^i=\d+;\s*/, ''); }); arSrc = 'ARC-Authentication-Results'; }
    var ar = arRaw.length ? parseAuthResults(arRaw[0]) : null;
    function res(method) { if (!ar) return null; var r = ar.results.filter(function (x) { return x.method === method; }); return r.length ? r : null; }
    var spf = res('spf'), dkim = res('dkim'), dmarc = res('dmarc');
    if (!spf) { var rs = first('received-spf'); if (rs) { var mm = /^\s*([a-z]+)/i.exec(rs); if (mm) spf = [{ method: 'spf', result: mm[1].toLowerCase(), props: {} }]; } }
    var dkimSigs = all('dkim-signature').map(function (v) { var m = /(?:^|;)\s*d=([^;\s]+)/i.exec(v); return m ? m[1].toLowerCase() : null; }).filter(Boolean);

    var dmarcRes = dmarc ? dmarc[0].result : null;
    var spfRes = spf ? spf[0].result : null;
    var dkimPass = dkim ? dkim.filter(function (d) { return d.result === 'pass'; }) : [];
    var dkimAligned = dkimPass.some(function (d) { var dd = (d.props['header.d'] || d.props['header.i'] || '').replace(/^@/, '').toLowerCase(); dd = dd.split('@').pop(); return dd && registrable(dd) === fromOrg; });
    var spfDomain = spf && spf[0].props['smtp.mailfrom'] ? spf[0].props['smtp.mailfrom'].split('@').pop().toLowerCase() : (retPath ? retPath.domain : '');
    var spfAligned = spfRes === 'pass' && spfDomain && registrable(spfDomain) === fromOrg;

    if (!ar) add('medium', 'no_auth_results', 'No authentication results in what you pasted. Paste the full original headers from your mail app so the check can see what your provider decided.');
    if (dmarcRes === 'pass') add('info', 'dmarc_pass', 'DMARC passed: your mail provider confirmed this really came from ' + fromOrg + '.');
    else if (dmarcRes === 'fail') add('critical', 'dmarc_fail', 'DMARC FAILED: this message claims to be from ' + fromOrg + ' but did not prove it. Treat it as forged.');
    else if (dmarcRes && dmarcRes !== 'none') add('medium', 'dmarc_' + dmarcRes, 'DMARC result was "' + dmarcRes + '", so the sender could not be confirmed.');
    else if (ar) {
      if (dkimAligned || spfAligned) add('low', 'no_dmarc_but_aligned', fromOrg + ' has no DMARC policy, but the message was signed or sent by ' + fromOrg + '.');
      else add('high', 'unproven_sender', 'Nothing proves this came from ' + fromOrg + ': no DMARC, and the signature/sender checks were for other domains.');
    }
    if (spfRes === 'fail') add('high', 'spf_fail', 'SPF failed: the server that sent this is not allowed to send for ' + (spfDomain || 'that domain') + '.');
    else if (spfRes === 'softfail') add('medium', 'spf_softfail', 'SPF soft-failed: the sending server is probably not authorised for ' + (spfDomain || 'that domain') + '.');
    if (dkim && !dkimPass.length && dkim.some(function (d) { return d.result === 'fail'; })) add('high', 'dkim_fail', 'The digital signature (DKIM) did not check out. The message may have been altered or forged.');
    if (dkimPass.length && !dkimAligned && dmarcRes !== 'pass') add('low', 'dkim_other', 'It was signed by ' + dkimPass.map(function (d) { return d.props['header.d'] || d.props['header.i']; }).join(', ') + ', not by ' + fromOrg + '. Common for mailing services, but it does not prove who wrote it.');

    if (replyTo && replyTo.domain && registrable(replyTo.domain) !== fromOrg) add('high', 'reply_to_elsewhere', 'Replies go to ' + replyTo.address + ', not to ' + from.address + '. Scammers do this so your answer reaches them.');
    if (retPath && retPath.domain && registrable(retPath.domain) !== fromOrg && dmarcRes !== 'pass') add('low', 'return_path', 'Bounces go to ' + retPath.domain + '. Normal for mailing services; just not proof.');

    var nameAddr = /[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})/i.exec(from.name);
    if (nameAddr && registrable(nameAddr[1].toLowerCase()) !== fromOrg) add('critical', 'name_shows_other_address', 'The sender name shows "' + nameAddr[0] + '" but the real address is ' + from.address + '.');
    var nameTokens = skeleton(from.name).replace(/[^a-z]+/g, ' ').trim();
    var nameJoined = nameTokens.replace(/ /g, '');
    var ntoks = nameTokens ? nameTokens.split(' ') : [];
    var orgSk = ORG_WORDS.map(skeleton);
    var orgish = ntoks.length === 1 || ntoks.some(function (t) { return orgSk.indexOf(t) >= 0; });
    Object.keys(BRANDS).forEach(function (k) {
      var bs = skeleton(k);
      var personal = PERSON_NAMES.indexOf(k) >= 0;
      var inName = (ntoks.indexOf(bs) >= 0 && (orgish || !personal)) || (!personal && bs.length >= 6 && nameJoined.indexOf(bs) >= 0);
      if (inName && !brandOwns(k, fromOrg)) add(FREE_MAIL.indexOf(fromOrg) >= 0 ? 'critical' : 'high', 'brand_name_wrong_domain', 'The name says "' + BRANDS[k].name + '" but the address is at ' + fromOrg + ', not ' + BRANDS[k].domains[0] + '.');
    });
    if (FREE_MAIL.indexOf(fromOrg) >= 0 && /\b(support|security|team|billing|service|department|bank|admin|helpdesk|help desk|account|official|payroll|hr|irs|claims)\b/i.test(from.name)) add('high', 'free_mail_as_org', 'An organisation name ("' + from.name + '") sent from a free ' + fromOrg + ' address. Real companies use their own domain.');
    var lk = brandHits(fromOrg.split('.')[0], fromOrg, mine);
    lk.forEach(function (h) { add(h.how === 'lookalike' ? 'critical' : h.how === 'brand-plus-words' && !h.bait ? 'medium' : 'high', 'lookalike_domain', 'The sending domain ' + fromOrg + ' imitates ' + h.brand + ' (' + h.domains[0] + ').'); });
    if (mine.indexOf(fromOrg) >= 0 && dmarcRes !== 'pass') add('critical', 'spoofing_you', 'This claims to come from your own domain ' + fromOrg + ' but did not pass DMARC. Someone may be spoofing you. A DMARC policy of reject stops this.');
    var links = extractLinks(input.headers).length;

    var worst = worstOf(findings);
    return {
      ok: true,
      from: from, replyTo: replyTo, returnPath: retPath, subject: decodeWords(first('subject') || ''), date: first('date'),
      checkedBy: ar ? (ar.server || 'your mail provider') : null, source: ar ? arSrc : null,
      spf: spfRes, dkim: dkim ? dkim.map(function (d) { return { result: d.result, domain: (d.props['header.d'] || d.props['header.i'] || '').replace(/^@/, '') }; }) : null,
      dmarc: dmarcRes, dkimSignedBy: dkimSigs, aligned: { dkim: dkimAligned, spf: !!spfAligned },
      hops: all('received').length, linksInHeaders: links,
      findings: findings, worst: worst,
      verdict: SEV_RANK[worst] >= 3 ? 'forged-or-suspicious' : SEV_RANK[worst] === 2 ? 'unconfirmed' : 'authentic-sender',
      advice: SEV_RANK[worst] >= 3 ? 'Do not reply, click, or pay. If it claims to be a company you deal with, contact them through their app or a number you already have.'
        : SEV_RANK[worst] === 2 ? 'The sender could not be fully confirmed. Verify any request for money or sign-in through another channel.'
        : 'The sender checks out. A real sender can still be a scammer, so judge what it asks for.',
      limits: 'Only the top Authentication-Results line is trusted, because your own provider wrote it. The other lines can be faked by the sender.'
    };
  }

  // ------------------------------------------------------------ 3. account recovery map
  var TYPE_W = { email: 3, phone: 3, bank: 3, money: 3, work: 3, cloud: 2, password: 3, social: 1, shopping: 1, other: 1 };
  var TF_WEAK = { none: 4, sms: 3, email: 3, app: 1, passkey: 0, key: 0 };
  var TF_LABEL = { none: 'no second step', sms: 'text-message codes', email: 'email codes', app: 'an authenticator app', passkey: 'a passkey', key: 'a security key' };
  function recoveryMap(input) {
    var accts = isObj(input) && Array.isArray(input.accounts) ? input.accounts : Array.isArray(input) ? input : null;
    if (!accts || !accts.length) return fail('NO_ACCOUNTS', 'Give { accounts: [ { name, type, twoFactor, recovery: [names], reused } ] }.');
    var byName = {}, list = [], errors = [];
    accts.forEach(function (a, i) {
      if (!isObj(a) || !a.name || !String(a.name).trim()) { errors.push({ code: 'NO_NAME', message: 'Account ' + (i + 1) + ' has no name.' }); return; }
      var name = String(a.name).trim(); var key = name.toLowerCase();
      if (byName[key]) { errors.push({ code: 'DUPLICATE', message: '"' + name + '" is listed twice.' }); return; }
      var type = TYPE_W[a.type] ? a.type : 'other';
      var tf = TF_WEAK[a.twoFactor] != null ? a.twoFactor : 'none';
      var node = { name: name, key: key, type: type, twoFactor: tf, reused: !!a.reused, recovery: (Array.isArray(a.recovery) ? a.recovery : a.recovery ? [a.recovery] : []).map(function (r) { return String(r).trim(); }).filter(Boolean) };
      byName[key] = node; list.push(node);
    });
    if (!list.length) return { ok: false, errors: errors };
    var findings = [];
    function add(sev, code, acct, msg) { findings.push({ severity: sev, code: code, account: acct, message: msg }); }
    // edges: r -> a means "whoever takes r can reset a"
    var out = {}; list.forEach(function (n) { out[n.key] = []; });
    list.forEach(function (n) {
      n.recovery.forEach(function (r) {
        var t = byName[r.toLowerCase()];
        if (!t) { add('low', 'unknown_recovery', n.name, n.name + ' recovers through "' + r + '", which is not in your list. Add it so its strength counts.'); return; }
        if (t.key === n.key) return;
        if (out[t.key].indexOf(n.key) < 0) out[t.key].push(n.key);
      });
    });
    function own(n) { return n.type === 'phone' ? (n.twoFactor === 'none' ? 4 : 1) : TF_WEAK[n.twoFactor] + (n.reused ? 3 : 0); }
    // easiest way in: own lock, or the weakest account that can reset it
    var eff = {}; list.forEach(function (n) { eff[n.key] = own(n); });
    for (var it = 0; it < list.length + 1; it++) {
      var changed = false;
      list.forEach(function (n) { list.forEach(function (m) { if (out[m.key].indexOf(n.key) >= 0 && eff[m.key] > eff[n.key]) { eff[n.key] = eff[m.key]; changed = true; } }); });
      if (!changed) break;
    }
    function reach(k) { var seen = {}, q = [k], r = []; seen[k] = 1; while (q.length) { var c = q.shift(); out[c].forEach(function (x) { if (!seen[x]) { seen[x] = 1; r.push(x); q.push(x); } }); } return r; }
    var results = list.map(function (n) {
      var blast = reach(n.key);
      var value = TYPE_W[n.type] + blast.reduce(function (s, k) { return s + TYPE_W[byName[k].type]; }, 0);
      var weakest = n.key, viaChain = null;
      if (eff[n.key] > own(n)) { list.forEach(function (m) { if (!viaChain && reach(m.key).indexOf(n.key) >= 0 && own(m) === eff[n.key]) viaChain = m.name; }); }
      return { name: n.name, type: n.type, twoFactor: n.twoFactor, reused: n.reused, ownWeakness: own(n), easiestWayIn: eff[n.key], weakestLink: viaChain, unlocks: blast.map(function (k) { return byName[k].name; }), risk: eff[n.key] * value };
    }).sort(function (a, b) { return b.risk - a.risk || b.unlocks.length - a.unlocks.length; });

    results.forEach(function (r) {
      var n = byName[r.name.toLowerCase()];
      var big = r.unlocks.length >= 2;
      if (n.type === 'phone') {
        if (n.twoFactor === 'none' && r.unlocks.length) add('critical', 'phone_no_pin', r.name, r.name + ' can reset ' + r.unlocks.length + ' account(s), and it has no carrier PIN. A SIM-swap scammer who moves your number gets all of them. Set a port-out/transfer PIN with your carrier.');
      } else {
        if ((n.twoFactor === 'none' || n.twoFactor === 'sms' || n.twoFactor === 'email') && (big || n.type === 'email')) add(n.twoFactor === 'none' ? 'critical' : 'high', 'master_key_weak', r.name, r.name + (r.unlocks.length ? ' unlocks ' + r.unlocks.length + ' other account(s) (' + r.unlocks.slice(0, 4).join(', ') + (r.unlocks.length > 4 ? '…' : '') + ')' : ' is an email account') + ' and is protected by ' + TF_LABEL[n.twoFactor] + '. Switch it to an authenticator app, passkey or security key first.');
        else if (n.twoFactor === 'none' && ['bank', 'money', 'work', 'cloud', 'password'].indexOf(n.type) >= 0) add('high', 'no_2fa', r.name, r.name + ' has no second step. Turn on an authenticator app or passkey.');
        if (n.reused) add('high', 'reused', r.name, r.name + ' shares a password with another site. One breach anywhere opens it. Give it its own password.');
      }
      if (r.weakestLink) add('high', 'weak_chain', r.name, r.name + ' is only as safe as ' + r.weakestLink + ', which can reset it and is easier to break into.');
      if (n.type === 'email' && !n.recovery.length) add('medium', 'no_recovery', r.name, r.name + ' has no recovery option listed. If you lose access you may be locked out of everything it unlocks. Add recovery codes or a second recovery method.');
    });
    list.forEach(function (n) { out[n.key].forEach(function (k) { if (out[k].indexOf(n.key) >= 0 && n.key < k) add('info', 'loop', n.name, n.name + ' and ' + byName[k].name + ' can reset each other. Fine, but both need strong protection.'); }); });

    var fixes = [];
    results.forEach(function (r) {
      var n = byName[r.name.toLowerCase()];
      if (n.type === 'phone' && n.twoFactor === 'none' && r.unlocks.length) fixes.push('Call your carrier and set a port-out (number transfer) PIN on ' + r.name + '.');
      else if (n.type !== 'phone' && (TF_WEAK[n.twoFactor] >= 3) && (r.unlocks.length || ['email', 'bank', 'money', 'work'].indexOf(n.type) >= 0)) fixes.push('Turn on an authenticator app, passkey or security key for ' + r.name + (r.unlocks.length ? ' (it unlocks ' + r.unlocks.length + ')' : '') + '.');
      if (n.reused) fixes.push('Give ' + r.name + ' its own unique password (a password manager makes this easy).');
    });
    var worst = worstOf(findings);
    return { ok: true, accounts: results, findings: findings, worst: worst, fixes: fixes.slice(0, 10), errors: errors.length ? errors : undefined,
      summary: findings.filter(function (f) { return f.severity === 'critical'; }).length + ' critical and ' + findings.filter(function (f) { return f.severity === 'high'; }).length + ' high-risk weak spots across ' + list.length + ' accounts.' };
  }

  // ------------------------------------------------------------ 4. password strength (offline)
  var COMMON = ('123456 password 12345678 qwerty 123456789 12345 1234 111111 1234567 dragon 123123 baseball abc123 football monkey letmein 696969 shadow master 666666 qwertyuiop 123321 mustang 1234567890 michael 654321 superman 1qaz2wsx 7777777 121212 000000 qazwsx 123qwe killer trustno1 jordan jennifer zxcvbnm asdfgh hunter buster soccer harley batman andrew tigger sunshine iloveyou 2000 charlie robert thomas hockey ranger daniel starwars klaster 112233 george computer michelle jessica pepper 1111 zxcvbn 555555 11111111 131313 freedom 777777 pass maggie 159753 aaaaaa ginger princess joshua cheese amanda summer love ashley nicole chelsea biteme matthew access yankees 987654321 dallas austin thunder taylor matrix mobilemail mom monitor monitoring montana moon moscow welcome welcome1 admin admin123 password1 password123 passw0rd p@ssw0rd qwerty123 abc12345 iloveyou1 football1 baseball1 lovely 123abc whatever donald login solo flower hello hello123 hottie loveme zaq1zaq1 aa123456 888888 123654 1q2w3e4r 1q2w3e 1qazxsw2 q1w2e3r4 qwe123 secret letmein1 changeme default guest test test123 root toor oracle chocolate butterfly jesus jesus1 blessed god faith angel angels family friends money summer2024 summer2025 winter2025 spring2026 fall2025 christmas').split(' ');
  var WORDS = ('the of and to in is you that it he was for on are as with his they at be this have from or one had by word but not what all were we when your can said there use an each which she do how their if will up other about out many then them these so some her would make like him into time has look two more write go see number no way could people my than first water been call who oil its now find long down day did get come made may part love life home house family money baby blue green red black white gold silver sun moon star sky fire ice snow rain storm river ocean sea lake rock stone tree forest garden flower rose apple orange banana cherry lemon pizza coffee tea sugar honey candy cookie dog cat horse tiger lion bear wolf eagle dragon monkey bunny puppy kitty fish bird spring summer winter autumn fall monday friday sunday january march april june july august october november december king queen prince princess angel devil god jesus christ lord heaven faith grace hope peace power happy lucky magic secret master shadow hunter killer soldier sailor captain pilot doctor teacher music guitar piano rock jazz soccer football baseball hockey golf tennis game player winner champion super ninja pirate cowboy hero boy girl man woman lady mister miss mother father brother sister friend lover sweet hot cool crazy dream freedom america texas vegas nevada california london paris tokyo summer car truck boat plane train road street city country world earth planet space galaxy computer internet google apple yahoo windows linux phone mobile access login admin user guest welcome hello thanks sorry please trust').split(' ');
  var COMMON_SET = {}; COMMON.forEach(function (w, i) { if (!COMMON_SET[w]) COMMON_SET[w] = i + 1; });
  var WORD_SET = {}; WORDS.forEach(function (w) { if (w.length >= 3) WORD_SET[w] = 1; });
  var ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1234567890', 'abcdefghijklmnopqrstuvwxyz', '0987654321', 'zyxwvutsrqponmlkjihgfedcba', 'poiuytrewq', 'lkjhgfdsa', 'mnbvcxz', '1qaz2wsx3edc', 'qazwsxedc'];
  function unleet(s) { return s.toLowerCase().replace(/[@4]/g, 'a').replace(/3/g, 'e').replace(/[1!|]/g, 'i').replace(/0/g, 'o').replace(/[$5]/g, 's').replace(/7/g, 't'); }
  function pool(s) {
    var p = 0; if (/[a-z]/.test(s)) p += 26; if (/[A-Z]/.test(s)) p += 26; if (/[0-9]/.test(s)) p += 10; if (/[^a-zA-Z0-9]/.test(s)) p += 33; if (/[^\x00-\x7f]/.test(s)) p += 100;
    return Math.max(p, 10);
  }
  function humanTime(sec) {
    if (!(sec >= 1)) return 'instantly';
    if (sec >= 3155760000 * 100) return 'centuries';
    var U = [['century', 3155760000], ['year', 31557600], ['month', 2629800], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]];
    for (var i = 0; i < U.length; i++) if (sec >= U[i][1]) { var r = Math.round(sec / U[i][1]); return r + ' ' + (r === 1 ? U[i][0] : U[i][0] === 'century' ? 'centuries' : U[i][0] + 's'); }
    return 'instantly';
  }
  function strength(input) {
    var pw = typeof input === 'string' ? input : isObj(input) ? input.password : null;
    if (typeof pw !== 'string' || !pw.length) return fail('NO_PASSWORD', 'Give { password }.');
    var userInputs = (isObj(input) && Array.isArray(input.userInputs) ? input.userInputs : []).map(function (x) { return String(x).toLowerCase(); }).filter(function (x) { return x.length >= 3; });
    var warnings = [], suggestions = [];
    var lower = pw.toLowerCase(), base = unleet(lower).replace(/[^a-z]+$/, '').replace(/^[^a-z]+/, '');
    var bits = 0;
    if (COMMON_SET[lower] || COMMON_SET[unleet(lower)] || COMMON_SET[base]) {
      var rank = COMMON_SET[lower] || COMMON_SET[unleet(lower)] || COMMON_SET[base];
      bits = Math.log2(rank + 1) + (/[A-Z]/.test(pw) ? 1 : 0) + Math.max(0, pw.length - base.length) * 3.3;
      warnings.push('This is one of the most-used passwords. Attackers try these first.');
    } else {
      var P = pool(pw), i = 0, n = pw.length;
      while (i < n) {
        var matched = false;
        // repeated characters
        var rep = 1; while (i + rep < n && pw[i + rep] === pw[i]) rep++;
        if (rep >= 3) { bits += Math.log2(P) + Math.log2(rep); i += rep; if (warnings.indexOf('Repeated characters like "aaa" add almost nothing.') < 0) warnings.push('Repeated characters like "aaa" add almost nothing.'); continue; }
        // keyboard or alphabet runs
        for (var r = 0; r < ROWS.length && !matched; r++) {
          for (var len = Math.min(n - i, ROWS[r].length); len >= 4; len--) {
            if (ROWS[r].indexOf(lower.substr(i, len)) >= 0) { bits += Math.log2(ROWS.length * 26) + Math.log2(len); i += len; matched = true; if (warnings.indexOf('Keyboard or alphabet runs like "qwerty" or "1234" are easy to guess.') < 0) warnings.push('Keyboard or alphabet runs like "qwerty" or "1234" are easy to guess.'); break; }
          }
        }
        if (matched) continue;
        // years and dates
        var y = /^(19\d\d|20[0-4]\d)/.exec(pw.slice(i));
        if (y) { bits += 7; i += 4; if (warnings.indexOf('Years and dates are easy to guess, especially birthdays.') < 0) warnings.push('Years and dates are easy to guess, especially birthdays.'); continue; }
        // dictionary words (with common letter swaps)
        for (var wl = Math.min(n - i, 12); wl >= 3 && !matched; wl--) {
          var seg = pw.substr(i, wl), segL = unleet(seg);
          if (WORD_SET[segL] || COMMON_SET[segL] || userInputs.indexOf(seg.toLowerCase()) >= 0) {
            var inUser = userInputs.indexOf(seg.toLowerCase()) >= 0;
            bits += (inUser ? 3 : Math.log2(20000)) + (/[A-Z]/.test(seg) ? 1 : 0) + (segL !== seg.toLowerCase() ? 1 : 0);
            i += wl; matched = true;
            if (inUser && warnings.indexOf('It contains your name or email. That is the first thing attackers try.') < 0) warnings.push('It contains your name or email. That is the first thing attackers try.');
          }
        }
        if (matched) continue;
        bits += Math.log2(P); i++;
      }
      userInputs.forEach(function (u) { if (lower.indexOf(u) >= 0 && warnings.indexOf('It contains your name or email. That is the first thing attackers try.') < 0) { warnings.push('It contains your name or email. That is the first thing attackers try.'); bits = Math.max(0, bits - 10); } });
    }
    if (/^\d+$/.test(pw)) warnings.push('Only numbers. Use words or a mix.');
    if (pw.length < 12) suggestions.push('Use at least 12 characters. Length beats symbols.');
    if (bits < 60) suggestions.push('Try 4 or 5 random unrelated words, like "lantern-cobalt-meadow-ferry", or let a password manager make one.');
    suggestions.push('Never reuse it on another site.');
    var guesses = Math.pow(2, bits);
    var score = bits < 28 ? 0 : bits < 36 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4;
    return {
      ok: true, bits: Math.round(bits * 10) / 10, score: score, label: ['very weak', 'weak', 'fair', 'strong', 'very strong'][score], length: pw.length,
      crackTime: { onlineThrottled: humanTime(guesses / (100 / 3600)), onlineFast: humanTime(guesses / 10), offlineSlowHash: humanTime(guesses / 1e4), offlineFastHash: humanTime(guesses / 1e10) },
      warnings: warnings, suggestions: suggestions,
      limits: 'An estimate from patterns and a built-in word list. A password built from personal facts an attacker can look up (pet, street, team) is weaker than this shows.'
    };
  }

  // ------------------------------------------------------------ 5. breach check (opt-in, k-anonymity)
  async function breachCheck(input) {
    var pw = typeof input === 'string' ? input : isObj(input) ? input.password : null;
    if (typeof pw !== 'string' || !pw.length) return fail('NO_PASSWORD', 'Give { password }.');
    var injected = (isObj(input) && typeof input.fetch === 'function') ? input.fetch : null;
    if (!injected && typeof fetch !== 'function') return fail('NO_NETWORK', 'No network access here.');
    var c = (root.crypto && root.crypto.subtle) ? root.crypto : globalThis.crypto;
    var h = new Uint8Array(await c.subtle.digest('SHA-1', new TextEncoder().encode(pw)));
    var hex = ''; for (var i = 0; i < h.length; i++) hex += (h[i] < 16 ? '0' : '') + h[i].toString(16);
    hex = hex.toUpperCase();
    var prefix = hex.slice(0, 5), suffix = hex.slice(5);
    var resp;
    var url = 'https://api.pwnedpasswords.com/range/' + prefix, opts = { headers: { 'Add-Padding': 'true' }, referrerPolicy: 'no-referrer', credentials: 'omit', cache: 'no-store' };
    try { resp = injected ? await injected(url, opts) : root.FinisterNet ? await root.FinisterNet.get(url, opts) : await fetch(url, opts); }
    catch (e) { return fail('NETWORK', 'Could not reach the breach service. Check your connection and try again.'); }
    if (!resp.ok) return fail('SERVICE', 'The breach service answered ' + resp.status + '. Try again later.');
    var body = await resp.text(), count = 0;
    body.split(/\r?\n/).some(function (line) { var p = line.split(':'); if (p[0] === suffix) { count = parseInt(p[1], 10) || 0; return true; } return false; });
    return { ok: true, breached: count > 0, count: count, sent: prefix,
      verdict: count > 0 ? 'Found in ' + count.toLocaleString('en-US') + ' leaked password lists. Stop using it everywhere, starting with email and banking.' : 'Not found in known leaks. That is good, but it is not proof it is strong.',
      privacy: 'Only the first 5 characters of a SHA-1 fingerprint (' + prefix + ') were sent. The service returns hundreds of matches and the comparison happens here.' };
  }

  var api = {
    _helpers: { punyDecode: punyDecode, unicodeHost: unicodeHost, skeleton: skeleton, editDistance: editDistance, registrable: registrable, extractLinks: extractLinks, parseHeaders: parseHeaders, parseAddress: parseAddress, parseAuthResults: parseAuthResults, BRANDS: BRANDS },
    'fgt.protector.link-check': { id: 'fgt.protector.link-check', run: linkTool },
    'fgt.protector.email-header-check': { id: 'fgt.protector.email-header-check', run: headerCheck },
    'fgt.protector.recovery-map': { id: 'fgt.protector.recovery-map', run: recoveryMap },
    'fgt.protector.password-strength': { id: 'fgt.protector.password-strength', run: strength },
    'fgt.protector.breach-check': { id: 'fgt.protector.breach-check', run: breachCheck, async: true }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.FinisterTools = root.FinisterTools || {}; Object.keys(api).forEach(function (k) { if (k !== '_helpers') root.FinisterTools[k] = api[k]; }); root.FinisterProtector = api; }
})(typeof window !== 'undefined' ? window : globalThis);
