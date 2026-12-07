// Finister Angel engine: plain-language scam help for you and your family.
// Runs in the browser (window.FinisterTools) and in Node (module.exports) for tests.
// Nothing here sends anything over the network. Link checks use Finister Protector's engine.
(function (root) {
  'use strict';

  function isObj(x) { return x && typeof x === 'object' && !Array.isArray(x); }
  function fail(code, message) { return { ok: false, errors: [{ code: code, message: message }] }; }
  function protector() {
    if (root.FinisterProtector) return root.FinisterProtector;
    try { if (typeof require === 'function') return require('../protector/engine.js'); } catch (e) { /* not available */ }
    return null;
  }

  // Official places to report and get help (checked Dec 7, 2026).
  var LINKS = {
    identitytheft: { name: 'IdentityTheft.gov (FTC report and recovery plan)', url: 'https://www.identitytheft.gov/' },
    reportfraud: { name: 'ReportFraud.ftc.gov (report a scam to the FTC)', url: 'https://reportfraud.ftc.gov/' },
    ic3: { name: 'FBI Internet Crime Complaint Center (IC3)', url: 'https://www.ic3.gov/' },
    equifax: { name: 'Equifax credit freeze, 800-685-1111', url: 'https://www.equifax.com/personal/credit-report-services/' },
    experian: { name: 'Experian credit freeze, 888-397-3742', url: 'https://www.experian.com/help/' },
    transunion: { name: 'TransUnion credit freeze, 888-909-8872', url: 'https://www.transunion.com/credit-help' },
    ippin: { name: 'IRS Identity Protection PIN', url: 'https://www.irs.gov/identity-theft-fraud-scams/get-an-identity-protection-pin' },
    ssablock: { name: 'Social Security: block electronic access', url: 'https://www.ssa.gov/help/block-access.html' },
    googlerec: { name: 'Google: recover your account', url: 'https://support.google.com/accounts/answer/7682439' },
    msrec: { name: 'Microsoft account recovery form', url: 'https://go.microsoft.com/fwlink/?linkid=2288285' },
    metarec: { name: 'Facebook and Instagram: hacked account help', url: 'https://www.meta.com/help/policies/539039418231124/' },
    aarp: { name: 'AARP Fraud Watch Network Helpline', url: 'https://www.aarp.org/money/scams-fraud/helpline.html' }
  };

  // ------------------------------------------------------------ 1. scam check
  // Each rule: pattern, what kind of scam it points to, weight, and a plain explanation.
  var RULES = [
    // ask for codes: always the most serious
    { id: 'code', type: 'account_takeover', w: 10, re: /\b(send|give|read|tell|forward|share|text)\b[^.?!\n]{0,40}\b(code|passcode|pin|otp)\b|\b(verification|security|one[- ]time|6[- ]digit|confirmation|login) code\b[^.?!\n]{0,40}\b(send|give|read|tell|share|reply)/i, say: 'Asks for a code that was sent to you. Those codes are the key to your account. Nobody legitimate asks for one.' },
    // payment methods scammers use
    { id: 'giftcard', type: 'payment', w: 9, re: /\bgift ?cards?\b|\b(itunes|apple|google play|steam|amazon|target|walmart|ebay|vanilla|razer gold)\s+(gift\s+)?cards?\b|\bscratch (off )?the back\b/i, say: 'Wants payment in gift cards. Only scammers ask for that.' },
    { id: 'crypto', type: 'payment', w: 7, re: /\b(bitcoin|btc|usdt|tether|crypto(currency)?|ethereum|eth wallet|crypto atm|bitcoin atm|coin ?atm|wallet address)\b/i, say: 'Brings up cryptocurrency. Crypto payments can\'t be reversed, which is why scammers want them.' },
    { id: 'wire', type: 'payment', w: 6, re: /\b(wire (transfer|the money|funds)|western union|moneygram|ria money|send cash|cash in (a|an) (box|envelope)|courier (will|to) (pick|collect)|overnight (the )?cash)\b/i, say: 'Wants a wire transfer, cash, or a courier to collect money. Hard or impossible to get back.' },
    { id: 'p2p', type: 'payment', w: 4, re: /\b(zelle|venmo|cash ?app|paypal friends)\b[^.\n]{0,60}\b(send|pay|transfer|yourself|verify|refund)\b|\b(send|pay|transfer)\b[^.\n]{0,40}\b(zelle|venmo|cash ?app)\b/i, say: 'Wants money through Zelle, Venmo or Cash App. Once sent, the bank usually can\'t pull it back.' },
    { id: 'move_money', type: 'impersonation', w: 8, re: /\b(move|transfer) (your )?(money|funds|savings)\b[^.\n]{0,40}\b(safe|secure|protected|new) account\b|\bsafe account\b/i, say: 'Tells you to move your money to a "safe account". Real banks and agencies never do this.' },
    // pressure
    { id: 'urgent', type: 'pressure', w: 3, re: /\b(urgent(ly)?|immediately|right away|act now|within (24|48|12|2) hours?|today only|final (notice|warning)|last chance|expires? (today|soon|in)|as soon as possible|don'?t delay)\b/i, say: 'Rushes you. Pressure is meant to stop you from thinking or checking.' },
    { id: 'threat', type: 'pressure', w: 5, re: /\b(arrest(ed)?|warrant|lawsuit|legal action|police will|sheriff|deport(ed|ation)?|suspend(ed)? (your )?(account|license|social|ssn)|frozen|jail|prosecut\w*|penalt(y|ies) will)\b/i, say: 'Threatens arrest, legal trouble or a frozen account. Agencies don\'t threaten people by text, email or phone call.' },
    { id: 'secret', type: 'pressure', w: 6, re: /\b(don'?t|do not|never) (tell|mention|say anything to|inform|contact) (anyone|anybody|your (bank|family|kids|children|mom|dad|wife|husband)|the bank|bank staff)\b|\bkeep (this|it) (between us|secret|confidential|quiet)\b/i, say: 'Tells you to keep it secret or not tell your bank. That is how scammers stop someone from warning you.' },
    // impersonation
    { id: 'gov', type: 'impersonation', w: 5, re: /\b(irs|internal revenue|social security( administration)?|ssa|medicare|fbi|ftc|uscis|immigration|homeland security|treasury department|u\.?s\.? marshals?|sheriff'?s? (office|department)|jury duty|court clerk)\b/i, say: 'Claims to be a government agency. Agencies contact you by mail first and never ask for gift cards, crypto or codes.' },
    { id: 'bank', type: 'impersonation', w: 3, re: /\b(fraud (department|team|alert)|bank security|unusual (activity|sign[- ]in)|suspicious (activity|transaction|login)|your account (has been|was|is) (locked|limited|suspended|compromised|on hold))\b/i, say: 'Says there is a problem with your account. Check by opening your bank\'s app or calling the number on your card, never the one in the message.' },
    { id: 'techsupport', type: 'tech_support', w: 6, re: /\b(virus|malware|hacked|infected)\b[^.\n]{0,60}\b(computer|device|phone|pc|mac)\b|\b(microsoft|apple|windows|geek squad|norton|mcafee) (support|security|technician|team|refund)\b|\bcall (this number|us|support) (now|immediately)\b/i, say: 'Claims your computer has a problem or offers "support". Real companies don\'t contact you about viruses.' },
    { id: 'remote', type: 'tech_support', w: 9, re: /\b(anydesk|teamviewer|ultraviewer|logmein|rustdesk|quick ?assist|screenconnect|remote (access|desktop|control))\b|\b(download|install) (this|the|an) app\b/i, say: 'Wants you to install an app that lets them control your device. Don\'t. That gives them everything on it.' },
    { id: 'delivery', type: 'delivery', w: 3, re: /\b(usps|ups|fedex|dhl|package|parcel|shipment|delivery)\b[^.\n]{0,80}\b(on hold|held|failed|unable to deliver|missed|redeliver\w*|address (is )?(incomplete|incorrect|update)|small fee|customs fee|reschedule)\b/i, say: 'Says a package is stuck and needs a fee or your address. Track packages only in the carrier\'s app or site, typed yourself.' },
    { id: 'toll', type: 'delivery', w: 5, re: /\b(unpaid|outstanding|overdue) (toll|tolls|parking|ticket|citation)\b|\b(e-?zpass|fastrak|sunpass|txtag|toll ?road|the toll|dmv)\b[^.\n]{0,60}\b(pay|balance|fee|suspend)\b/i, say: 'Says you owe a toll or ticket. These texts are a very common scam right now. Check your toll account directly.' },
    { id: 'utility', type: 'impersonation', w: 4, re: /\b(power|electric(ity)?|gas|water|service) (will be|is going to be|to be) (shut ?off|disconnected|cut off)\b/i, say: 'Threatens to cut off a utility. Utilities send written notice first; call the number on your bill.' },
    // prizes and refunds
    { id: 'prize', type: 'prize', w: 5, re: /\b(you('| ha)ve won|you won|winner|lottery|sweepstakes|jackpot|claim your (prize|reward|winnings)|inheritance|beneficiary|unclaimed (funds|money)|grant (approved|money))\b/i, say: 'Says you won something or are owed money. If you have to pay a fee to collect, it\'s a scam.' },
    { id: 'fee', type: 'prize', w: 4, re: /\b(processing|release|clearance|customs|tax|transfer|activation|shipping) fee\b|\bpay (a|the) (small )?fee\b/i, say: 'Asks for a fee first. Real prizes, refunds and loans don\'t need one.' },
    { id: 'overpay', type: 'overpayment', w: 7, re: /\b(sent you too much|overpaid|over-?payment|accidentally (sent|paid|refunded)|refund(ed)? (you )?too much|send (back )?the (difference|extra|rest))\b/i, say: 'Says they paid you too much and asks you to send the difference. The first payment will bounce, and your money won\'t come back.' },
    // family emergency
    { id: 'family', type: 'family_emergency', w: 7, re: /\b(grandma|grandpa|grandmother|grandfather|nana|papa|mom|dad|auntie|uncle)\b[^.\n]{0,40}\b(it'?s me|i'?m in (trouble|jail)|need (help|money|bail))\b|\b(bail (money)?|i'?m in jail|car accident)\b[^.\n]{0,60}\b(money|send|wire|help)\b|\bnew (phone )?number\b[^.\n]{0,40}\b(mom|dad|it'?s me|save (it|this))\b/i, say: 'Someone claims to be family in trouble. Hang up and call that person on the number you already have, or ask your family code word.' },
    // romance and investment
    { id: 'romance', type: 'romance', w: 4, re: /\b(my (love|darling|dear|sweetheart|beloved|honey|baby)|i love you|soul ?mate|destiny brought|god brought you)\b/i, say: 'Uses quick, intense affection. Romance scammers build feelings fast before asking for money.' },
    { id: 'abroad', type: 'romance', w: 5, re: /\b(deployed|on (an|the) oil rig|offshore|peace ?keeping|un mission|stuck (in|at) (customs|the airport)|working overseas|can'?t (video|facetime) (call|chat))\b/i, say: 'Says they are overseas, deployed or on an oil rig, or can\'t video chat. Classic signs of a romance scam.' },
    { id: 'move_app', type: 'romance', w: 3, re: /\b(text|message|talk|chat|contact) me (on|via|through) (whatsapp|telegram|signal|hangouts|google chat|line|wechat)\b|\b(add me on|let'?s (move|switch|talk) (to|on)) (whatsapp|telegram|signal|wechat)\b/i, say: 'Wants to move the chat to WhatsApp, Telegram or similar, away from the site that can spot scammers.' },
    { id: 'invest', type: 'investment', w: 6, re: /\b(guaranteed (returns?|profit)|risk[- ]free (profit|investment)|double your (money|investment)|(\d{2,3})% (return|profit|per (day|week|month))|trading (platform|app|mentor|signals)|my (uncle|aunt|cousin|mentor) (is an? )?(expert|analyst|trader)|forex|liquidity mining|arbitrage (bot|trading))\b/i, say: 'Promises big or guaranteed investment returns. No real investment guarantees profit, and fake trading apps show gains that can never be withdrawn.' },
    { id: 'wrong_number', type: 'investment', w: 2, re: /^\s*(hi|hello|hey)[,!.]?\s+(is this|are you) [a-z]+\??\s*$|\b(sorry,? )?wrong number\b/im, say: 'A "wrong number" opener from a stranger. Many long-running investment and romance scams start this way.' },
    // jobs
    { id: 'job', type: 'job', w: 4, re: /\b(work from home|remote (job|position)|part[- ]time (job|work)|earn \$?\d{2,4}(\+)? (a|per) (day|hour|week)|easy money|no experience (needed|required)|hiring now|job offer)\b/i, say: 'Offers easy, well-paid work. Real employers interview you and don\'t pay for "tasks" up front.' },
    { id: 'task_job', type: 'job', w: 6, re: /\b(like|rate|review|optimi[sz]e) (videos|products|apps|hotels)\b[^.\n]{0,40}\b(earn|pay|commission)\b|\b(deposit|top[- ]?up) (to )?(unlock|continue|complete) (tasks|orders|your earnings)\b|\b(buy|purchase) (your own )?(equipment|supplies|laptop)\b[^.\n]{0,40}\b(check|reimburse)/i, say: 'A "task job" or asks you to buy equipment with their check. Both end with you paying them.' },
    { id: 'check', type: 'overpayment', w: 6, re: /\b(deposit (this|the) check|mobile deposit|cashier'?s check)\b[^.\n]{0,80}\b(send|wire|buy|return|keep the rest)\b/i, say: 'Asks you to deposit a check and send some money on. The check will bounce days later, and you\'ll owe the bank.' },
    // personal info asks
    { id: 'pii', type: 'identity', w: 6, re: /\b(confirm|verify|update|provide|send|enter)\b[^.\n]{0,40}\b(social security( number)?|ssn|date of birth|bank (account|details|login)|card (number|details)|routing number|pin|password|mother'?s maiden name|driver'?s licen[cs]e)\b/i, say: 'Asks you to confirm personal or bank details. Companies you deal with already have them.' },
    { id: 'login_link', type: 'account_takeover', w: 3, re: /\b(click|tap|log ?in|sign ?in|verify)\b[^.\n]{0,40}\b(link|below|here|button)\b/i, say: 'Wants you to sign in through a link. Open the app or type the address yourself instead.' },
    { id: 'callnum', type: 'tech_support', w: 2, re: /\bcall\b[^.\n]{0,30}\(?\b\d{3}\)?[-. ]?\d{3}[-. ]?\d{4}\b/i, say: 'Gives a phone number to call. Scammers answer those numbers. Use the number on the back of your card or on the company\'s own site.' }
  ];
  var TYPES = {
    account_takeover: { name: 'Account takeover', what: 'Someone is trying to get into one of your accounts.', todo: ['Don\'t send any code or click the link.', 'If you already did, change that account\'s password now and turn on an authenticator app.', 'Use Angel\'s "I\'ve been hacked" plan for the account.'] },
    payment: { name: 'Untraceable payment', what: 'Someone wants money in a way that can\'t be traced or reversed.', todo: ['Don\'t pay.', 'If you already paid with a gift card, call the card company on the number on the card and ask them to freeze it, and keep the receipt.', 'Report it at ReportFraud.ftc.gov.'] },
    impersonation: { name: 'Impostor (government, bank or company)', what: 'Someone is pretending to be an agency, your bank or a company.', todo: ['Hang up or don\'t reply.', 'Contact the real organization with a number you find yourself: the back of your card, a bill, or its official .gov site.', 'Report it at ReportFraud.ftc.gov.'] },
    tech_support: { name: 'Fake tech support', what: 'Someone wants you to believe your device has a problem so they can get in or get paid.', todo: ['Don\'t call the number or install anything.', 'If you let them in, disconnect from the internet, then have a trusted person or shop check the device.', 'Change passwords from a different, clean device.'] },
    delivery: { name: 'Fake delivery or toll notice', what: 'A text or email about a package, toll or ticket that leads to a fake payment page.', todo: ['Don\'t tap the link.', 'Check the tracking number or toll balance in the official app, or on a site you type yourself.', 'If you entered a card number, call your bank and cancel the card.'] },
    prize: { name: 'Prize, grant or inheritance scam', what: 'Promises money you didn\'t expect, then asks for a fee.', todo: ['Don\'t pay any fee.', 'Real prizes never cost money to collect.', 'Report it at ReportFraud.ftc.gov.'] },
    overpayment: { name: 'Overpayment or fake check', what: 'You\'re sent money or a check and asked to send some back. Their payment will vanish.', todo: ['Don\'t send anything back.', 'Wait for your bank to confirm the money is truly cleared, which can take weeks, or just return the check.', 'Tell your bank if you deposited it.'] },
    family_emergency: { name: 'Family emergency (grandparent) scam', what: 'Someone pretends to be a relative in trouble, sometimes with an AI-copied voice.', todo: ['Hang up and call your relative on the number you already have.', 'Ask your family code word if you have one.', 'Never send bail or hospital money to someone who calls you first.'] },
    romance: { name: 'Romance scam', what: 'A new online love interest who can\'t meet in person and will soon need money.', todo: ['Don\'t send money, gift cards or crypto, whatever the story.', 'Search their photos with a reverse image search.', 'Talk to someone you trust about the relationship.'] },
    investment: { name: 'Investment or crypto scam', what: 'A stranger steers you to a trading app or "opportunity" that can never pay out.', todo: ['Don\'t deposit more, even to "unlock" a withdrawal.', 'Check any adviser on FINRA BrokerCheck before investing.', 'Report losses at ic3.gov.'] },
    job: { name: 'Job scam', what: 'A too-good job that ends with you paying for tasks, equipment or a bounced check.', todo: ['Don\'t pay to start a job or deposit their check.', 'Look up the company yourself and apply through its own site.', 'Report it at ReportFraud.ftc.gov.'] },
    identity: { name: 'Identity theft attempt', what: 'Someone is collecting details to open accounts in your name.', todo: ['Don\'t send personal details.', 'If you did, freeze your credit at all three bureaus today.', 'Use Angel\'s recovery plan for "I gave out my Social Security number".'] },
    pressure: { name: 'Pressure tactic', what: 'The message leans on fear or hurry.', todo: ['Slow down. Anything real can wait an hour while you check it.'] }
  };
  function snippet(text, m) {
    var s = Math.max(0, m.index - 20), e = Math.min(text.length, m.index + m[0].length + 20);
    return (s > 0 ? '…' : '') + text.slice(s, e).replace(/\s+/g, ' ').trim() + (e < text.length ? '…' : '');
  }
  function scamCheck(input) {
    if (typeof input === 'string') input = { text: input };
    if (!isObj(input) || typeof input.text !== 'string' || !input.text.trim()) return fail('NO_TEXT', 'Paste the message, or describe the call in your own words.');
    var text = input.text.slice(0, 20000);
    var flags = [], typeScore = {}, score = 0;
    RULES.forEach(function (r) {
      var m = r.re.exec(text);
      if (!m) return;
      flags.push({ id: r.id, type: r.type, weight: r.w, says: r.say, quote: snippet(text, m) });
      score += r.w; typeScore[r.type] = (typeScore[r.type] || 0) + r.w;
    });
    // combinations that are almost always a scam
    var ids = flags.map(function (f) { return f.id; });
    function has(x) { return ids.indexOf(x) >= 0; }
    var payment = has('giftcard') || has('crypto') || has('wire') || has('p2p');
    if (payment && (has('gov') || has('bank') || has('threat') || has('techsupport'))) { score += 8; flags.push({ id: 'combo_pay_impostor', type: 'impersonation', weight: 8, says: 'An "official" caller who wants gift cards, crypto, wire or app payments. No agency or bank ever does this.', quote: '' }); if (has('gov') || has('bank') || has('techsupport')) typeScore.impersonation = (typeScore.impersonation || 0) + 8; }
    if ((has('romance') || has('abroad') || has('move_app')) && (payment || has('fee') || has('invest'))) { score += 8; flags.push({ id: 'combo_romance_money', type: 'romance', weight: 8, says: 'Affection plus a request for money or an investment. This is the pattern of romance and "pig-butchering" scams.', quote: '' }); typeScore.romance = (typeScore.romance || 0) + 8; }
    if (has('secret') && payment) { score += 5; }

    var links = [];
    var Pr = protector();
    if (Pr) {
      var lr = Pr['fgt.protector.link-check'].run({ text: text, trusted: input.trusted || [] });
      if (lr.ok && lr.count) {
        links = lr.links.map(function (l) { return { link: l.input, site: l.site, verdict: l.verdict, why: (l.findings.filter(function (f) { return f.severity !== 'info'; })[0] || {}).message || '' }; });
        lr.links.forEach(function (l) {
          if (l.verdict === 'danger') { score += 8; flags.push({ id: 'bad_link', type: 'account_takeover', weight: 8, says: 'Has a dangerous link (' + l.site + '): ' + ((l.findings.filter(function (f) { return f.severity === 'critical' || f.severity === 'high'; })[0] || {}).message || 'it imitates another site.'), quote: l.input }); typeScore.account_takeover = (typeScore.account_takeover || 0) + 8; }
          else if (l.verdict === 'caution') { score += 3; flags.push({ id: 'odd_link', type: 'account_takeover', weight: 3, says: 'Has a link that needs care (' + l.site + ').', quote: l.input }); }
        });
      }
    }

    var riskyLink = links.some(function (l) { return l.verdict === 'danger' || l.verdict === 'caution'; });
    if ((has('delivery') || has('toll')) && riskyLink) { score += 5; flags.push({ id: 'combo_notice_link', type: 'delivery', weight: 5, says: 'A package or toll notice with a link to a site that is not the real carrier or toll agency. This is how fake payment pages are reached.', quote: '' }); typeScore.delivery = (typeScore.delivery || 0) + 5; }

    var ranked = Object.keys(typeScore).filter(function (t) { return t !== 'pressure'; }).sort(function (a, b) { return typeScore[b] - typeScore[a]; });
    var main = ranked[0] || (typeScore.pressure ? 'pressure' : null);
    var verdict = score >= 12 ? 'likely-scam' : score >= 6 ? 'suspicious' : flags.length ? 'some-caution' : 'no-common-signs';
    var head = { 'likely-scam': 'This looks like a scam.', suspicious: 'This has warning signs of a scam.', 'some-caution': 'A small warning sign. Probably fine, but check before acting.', 'no-common-signs': 'No common scam signs found.' }[verdict];
    var todo = main ? TYPES[main].todo.slice() : [];
    if (verdict === 'no-common-signs') todo = ['If it asks for money, a code, or personal details, still check with the sender another way first.'];
    var report = verdict === 'likely-scam' || verdict === 'suspicious' ? [LINKS.reportfraud] : [];
    if (main === 'investment' || main === 'romance' || main === 'job') report.push(LINKS.ic3);
    return {
      ok: true, verdict: verdict, headline: head, score: score,
      kind: main ? { id: main, name: TYPES[main].name, what: TYPES[main].what } : null,
      alsoLooksLike: ranked.slice(1, 3).map(function (t) { return TYPES[t].name; }),
      flags: flags.sort(function (a, b) { return b.weight - a.weight; }), links: links,
      whatToDo: todo, report: report,
      goldenRules: ['Never share a code that was texted or emailed to you.', 'Nobody legitimate wants gift cards, crypto or a wire transfer.', 'Hang up and call back on a number you look up yourself.'],
      limits: 'Angel looks for the patterns scams use. A new kind of scam, or a polite one, can slip past. If anything asks for money or a code, check it another way.'
    };
  }

  // ------------------------------------------------------------ 2. recovery plan
  var PLANS = {
    'email-hacked': { title: 'My email was hacked', steps: [
      ['now', 'From a phone or computer you trust, try to sign in and change the password. If you can\'t get in, use the provider\'s recovery page.', ['googlerec', 'msrec']],
      ['now', 'Sign out every other session and turn on an authenticator app or passkey (not text messages).', []],
      ['now', 'Check mail settings for anything you didn\'t set: forwarding rules, filters that delete mail, a changed recovery phone or email.', []],
      ['today', 'Change the password of every account that resets through this email, starting with banking, money apps and your phone carrier.', []],
      ['today', 'Warn your contacts that messages from you may be fake, especially any asking for money or gift cards.', []],
      ['this week', 'Run Finister Protector\'s Account map so one inbox can\'t unlock everything again.', []]
    ] },
    'social-hacked': { title: 'My Facebook, Instagram or other social account was hacked', steps: [
      ['now', 'Use the site\'s own hacked-account page to get back in. Don\'t pay anyone who offers to "recover" it.', ['metarec']],
      ['now', 'Change the password, remove unknown devices and phone numbers, and turn on an authenticator app.', []],
      ['today', 'Post or message friends that any money requests or "investment wins" from you were not you.', []],
      ['today', 'If your email was also changed, follow the "My email was hacked" plan first.', []]
    ] },
    'bank-fraud': { title: 'Money left my bank account that I didn\'t send', steps: [
      ['now', 'Call your bank on the number on the back of your card or in its app. Say "unauthorized transaction" and ask them to freeze the account and the transfers.', []],
      ['now', 'Change your bank password and turn on the strongest sign-in option it offers.', []],
      ['today', 'Write down dates, amounts and every call with the bank. Report it to the FTC; the report helps with the bank claim.', ['identitytheft']],
      ['today', 'Freeze your credit at all three bureaus. It\'s free.', ['equifax', 'experian', 'transunion']],
      ['this week', 'If a scammer tricked you into sending it, also report to the FBI.', ['ic3']]
    ] },
    'card-fraud': { title: 'Charges on my card I didn\'t make', steps: [
      ['now', 'Lock or cancel the card in your bank\'s app, or call the number on its back.', []],
      ['today', 'Dispute each charge with the card company. Credit cards limit what you owe for fraud.', []],
      ['today', 'Update the new card wherever you pay bills automatically.', []],
      ['this week', 'If you entered the card on a link from a text or email, report it.', ['reportfraud']]
    ] },
    'identity-theft': { title: 'Someone opened accounts or filed taxes in my name', steps: [
      ['now', 'Report it at IdentityTheft.gov. It builds your official report and a step-by-step plan.', ['identitytheft']],
      ['now', 'Freeze your credit at all three bureaus.', ['equifax', 'experian', 'transunion']],
      ['today', 'Call the fraud department of each company where an account was opened. Ask them to close it and send written confirmation.', []],
      ['today', 'Get an IRS Identity Protection PIN so nobody else can file taxes as you.', ['ippin']],
      ['this week', 'Consider blocking electronic access to your Social Security record.', ['ssablock']],
      ['this week', 'Check your credit reports for anything else you don\'t recognize.', []]
    ] },
    'gave-ssn': { title: 'I gave out my Social Security number', steps: [
      ['now', 'Freeze your credit at all three bureaus. That blocks new accounts in your name.', ['equifax', 'experian', 'transunion']],
      ['today', 'Get an IRS Identity Protection PIN.', ['ippin']],
      ['today', 'Report the scam to the FTC.', ['identitytheft']],
      ['this week', 'Consider blocking electronic access to your Social Security record.', ['ssablock']]
    ] },
    'gave-password': { title: 'I typed my password into a fake site', steps: [
      ['now', 'Change that password right away on the real site (type the address yourself), and on every site where you used the same one.', []],
      ['now', 'Turn on an authenticator app or passkey for that account.', []],
      ['today', 'Check the account for changes you didn\'t make: email, phone, payment methods, recent orders.', []],
      ['today', 'If it was your email or bank, follow that plan too.', []]
    ] },
    'gave-remote-access': { title: 'I let someone control my computer or phone', steps: [
      ['now', 'Disconnect from the internet (Wi-Fi off, cable out). Hang up on them.', []],
      ['now', 'From a different, trusted device, call your bank and card companies and change your email and bank passwords.', []],
      ['today', 'Have the device checked and cleaned by someone you trust, or reset it to factory settings.', []],
      ['today', 'Report it to the FTC and, if money was taken, the FBI.', ['reportfraud', 'ic3']]
    ] },
    'sent-money': { title: 'I sent money to a scammer', steps: [
      ['now', 'Contact the company you paid through right away and ask them to reverse it: your bank for a wire or Zelle, the app for Venmo or Cash App, the card company for a gift card (have the card and receipt).', []],
      ['now', 'Stop all contact with the scammer. Don\'t pay anyone who promises to get your money back. That is a second scam.', []],
      ['today', 'Report it to the FTC and the FBI.', ['reportfraud', 'ic3']],
      ['today', 'If you gave personal details too, freeze your credit.', ['equifax', 'experian', 'transunion']],
      ['this week', 'Talk it through with someone you trust. This happens to careful, smart people.', ['aarp']]
    ] },
    'phone-taken': { title: 'My phone suddenly has no service (possible SIM swap)', steps: [
      ['now', 'From another phone, call your carrier. Say you think your number was ported or swapped, and ask them to restore it and add a port-out PIN.', []],
      ['now', 'From a trusted device, change your email and bank passwords. Your texts may be going to a criminal.', []],
      ['today', 'Move important accounts from text-message codes to an authenticator app or passkey.', []],
      ['today', 'Report it to the FTC and, if money was taken, the FBI.', ['identitytheft', 'ic3']]
    ] },
    'crypto-sent': { title: 'I sent crypto to a scammer or a fake trading app', steps: [
      ['now', 'Stop sending. Any "fee" or "tax" to unlock a withdrawal is more of the scam.', []],
      ['now', 'Save everything: wallet addresses, transaction IDs, app names, chats and screenshots.', []],
      ['today', 'Report it to the FBI with those details.', ['ic3']],
      ['today', 'Tell the exchange you sent from. Some can flag the receiving wallet.', []],
      ['this week', 'Beware of "recovery" services that contact you. They are usually the same scammers.', ['aarp']]
    ] }
  };
  function recoveryPlan(input) {
    var key = typeof input === 'string' ? input : isObj(input) ? input.situation : null;
    if (!key) return { ok: true, situations: Object.keys(PLANS).map(function (k) { return { id: k, title: PLANS[k].title }; }) };
    var p = PLANS[key];
    if (!p) return fail('UNKNOWN_SITUATION', 'Pick one of: ' + Object.keys(PLANS).join(', ') + '.');
    return { ok: true, situation: key, title: p.title,
      steps: p.steps.map(function (s, i) { return { n: i + 1, when: s[0], step: s[1], links: s[2].map(function (k) { return LINKS[k]; }) }; }),
      note: 'Do the "now" steps first, in order. Write down what you did and when; it helps with banks and reports.' };
  }

  // ------------------------------------------------------------ 3. family safety checklist
  var CHECKS = [
    ['credit-freeze', 'Identity', 'Freeze your credit at Equifax, Experian and TransUnion (free, and you can lift it when you apply for credit).', ['equifax', 'experian', 'transunion']],
    ['kids-freeze', 'Identity', 'Freeze credit for each child too. Children\'s identities are stolen because nobody checks them for years.', ['equifax', 'experian', 'transunion']],
    ['ip-pin', 'Identity', 'Get an IRS Identity Protection PIN for everyone who files taxes.', ['ippin']],
    ['email-2fa', 'Accounts', 'Protect your main email with an authenticator app, passkey or security key.', []],
    ['password-manager', 'Accounts', 'Use a password manager so every account has its own password.', []],
    ['recovery-codes', 'Accounts', 'Print backup codes for your main email and keep them somewhere safe at home.', []],
    ['carrier-pin', 'Phone', 'Ask your phone carrier for a port-out (number transfer) PIN on every line.', []],
    ['updates', 'Phone', 'Turn on automatic updates on phones, tablets and computers.', []],
    ['bank-alerts', 'Money', 'Turn on bank and card alerts for every purchase and transfer.', []],
    ['p2p-limits', 'Money', 'Set the lowest daily limit you can live with on Zelle, Venmo and Cash App.', []],
    ['code-word', 'Family', 'Agree on a family code word to prove who\'s calling in an "emergency".', []],
    ['hang-up-rule', 'Family', 'Agree as a family: hang up and call back on a number you look up yourself, whoever they say they are.', []],
    ['trusted-contact', 'Family', 'Add a trusted contact at your bank and brokerage, someone they can call if something looks wrong.', []],
    ['talk-scams', 'Family', 'Show older relatives the three golden rules: no codes, no gift cards or crypto, call back yourself.', []]
  ];
  function checklist(input) {
    var done = isObj(input) && Array.isArray(input.done) ? input.done : [];
    var items = CHECKS.map(function (c) { return { id: c[0], group: c[1], text: c[2], links: c[3].map(function (k) { return LINKS[k]; }), done: done.indexOf(c[0]) >= 0 }; });
    var count = items.filter(function (i) { return i.done; }).length;
    var next = items.filter(function (i) { return !i.done; })[0] || null;
    return { ok: true, items: items, done: count, total: items.length, percent: Math.round(100 * count / items.length), next: next,
      message: count === items.length ? 'Every step done. Check again once a year.' : count + ' of ' + items.length + ' done. Next: ' + next.text };
  }

  // ------------------------------------------------------------ 4. which Finister tool?
  var ROUTES = [
    [/\b(link|url|website|site|click)\b/i, 'Finister Protector: Link check', '../protector/#t-link'],
    [/\b(email|e-mail|sender|from address|spoof)\b/i, 'Finister Protector: Email sender check', '../protector/#t-mail'],
    [/\b(password|passphrase|leak(ed)?|breach)\b/i, 'Finister Protector: Password check', '../protector/#t-pw'],
    [/\b(2fa|two[- ]factor|recovery|account map|sim swap|phone number)\b/i, 'Finister Protector: Account map', '../protector/#t-map'],
    [/\b(share|post|paste|send|redact|black out|ssn in|card number in)\b/i, 'Finister Protect: Leak scanner', '../protect/#t-scan'],
    [/\b(encrypt|lock|private file|will|trust papers)\b/i, 'Finister Protect: Lock a file', '../protect/#t-lock'],
    [/\b(photo|picture|gps|location)\b/i, 'Finister Protect: Photo cleaner', '../protect/#t-photo'],
    [/\b(download|installer|checksum|hash|fingerprint)\b/i, 'Finister Protect: File fingerprint', '../protect/#t-fp'],
    [/\b(scam|text message|call(ed)?|caller|gift card|crypto|romance|job offer|prize)\b/i, 'Finister Angel: Is this a scam?', '#t-scam'],
    [/\b(hacked|stolen|identity theft|fraud|sent money|lost)\b/i, 'Finister Angel: I\'ve been hacked', '#t-help'],
    [/\b(my website|my site|headers|dns|dmarc|tls|certificate)\b/i, 'Finister Guard Tester', '../guard-tester/']
  ];
  function route(input) {
    var q = typeof input === 'string' ? input : isObj(input) ? input.need : '';
    if (!q || !String(q).trim()) return fail('NO_NEED', 'Say what you need help with.');
    var out = ROUTES.filter(function (r) { return r[0].test(q); }).map(function (r) { return { tool: r[1], link: r[2] }; });
    if (!out.length) out = [{ tool: 'Finister Angel: Is this a scam?', link: '#t-scam' }];
    return { ok: true, suggestions: out.slice(0, 3) };
  }

  var api = {
    _helpers: { LINKS: LINKS, RULES: RULES, PLANS: PLANS },
    'fgt.angel.scam-check': { id: 'fgt.angel.scam-check', run: scamCheck },
    'fgt.angel.recovery-plan': { id: 'fgt.angel.recovery-plan', run: recoveryPlan },
    'fgt.angel.safety-checklist': { id: 'fgt.angel.safety-checklist', run: checklist },
    'fgt.angel.tool-finder': { id: 'fgt.angel.tool-finder', run: route }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.FinisterTools = root.FinisterTools || {}; Object.keys(api).forEach(function (k) { if (k !== '_helpers') root.FinisterTools[k] = api[k]; }); root.FinisterAngel = api; }
})(typeof window !== 'undefined' ? window : globalThis);
