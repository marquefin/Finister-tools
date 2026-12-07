/* Finister site CSP reporter: when this page's Content-Security-Policy blocks something, tell
   Finister Guard which directive and what kind of thing it blocked (origin or keyword only).
   No page content, no query strings, no cookies. At most 5 reports per page view.
   Finister Global Trust, founder Marque Treyvaughn Finister. */
(function () {
  var sent = 0, seen = {};
  var END = 'https://br-sweet-glade-bdk1d7x0-guard.compute.c-8.us-east-2.aws.neon.tech/csp-report';
  document.addEventListener('securitypolicyviolation', function (e) {
    if (sent >= 5 || !navigator.sendBeacon) return;
    var key = e.effectiveDirective + ' ' + e.blockedURI;
    if (seen[key]) return; seen[key] = 1; sent++;
    var page = location.origin + location.pathname;
    var body = JSON.stringify({ 'csp-report': { 'document-uri': page, 'blocked-uri': e.blockedURI || 'inline', 'effective-directive': e.effectiveDirective, 'disposition': e.disposition || 'enforce' } });
    try { navigator.sendBeacon(END, new Blob([body], { type: 'text/plain' })); } catch (x) {}
  });
})();
