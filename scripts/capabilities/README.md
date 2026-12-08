# Capability menus

Adds a "What can <page> do for you?" menu to each Finister page on the public site: goal filters,
a search box, and cards that say what the user gets, the steps and the honest limits, with
"Open this tool" and "Try a sample" buttons that jump to the right tab and field.

- `pages.mjs`: the content for every page. Write it from what the page's tools really do.
- `capabilities.css`, `capabilities.js`: shared look and behaviour, copied to `shield/` on the site.
- `apply.mjs`: puts the menu on each page between `fgt-capabilities` markers. Safe to run again.

Run against a gh-pages checkout, then rebuild the security headers:

```
node scripts/capabilities/apply.mjs <gh-pages dir>
node scripts/site-csp/csp-meta.bundle.mjs <gh-pages dir>
node scripts/capabilities/apply.mjs <gh-pages dir> --check
```

The menu content is static HTML, so it reads fine without JavaScript. The script only adds
filtering and the buttons, and uses no inline handlers, so the pages' strict CSP is unchanged.
A card opens its tool with `open.click` (a tab button), then scrolls to `open.scroll` and
focuses `open.focus`. Targets built by the page's own script are looked up at click time.
