# Site security header (meta CSP)

GitHub Pages can't send HTTP headers, so every page on the gh-pages branch carries its
Content-Security-Policy and referrer policy as `<meta>` tags instead. This tool writes them.

Run it on a checkout of the gh-pages branch after adding or changing pages, before pushing:

```
node scripts/site-csp/csp-meta.bundle.mjs /path/to/gh-pages-checkout          # add or refresh the tags
node scripts/site-csp/csp-meta.bundle.mjs /path/to/gh-pages-checkout --check  # exit 1 if any page is missing them
```

`csp-meta.bundle.mjs` is `csp-meta.mjs` with its three libraries built in, so it needs no `npm install`
(that is what lets the scheduled build add the header on its own). It writes exactly the same pages as
`csp-meta.mjs`. Their licences are in `THIRD_PARTY_LICENSES.txt`.

After editing `csp-meta.mjs`, rebuild the bundle (versions pinned in `package-lock.json`):

```
cd scripts/site-csp && npm ci
npx --yes esbuild@0.28.2 csp-meta.mjs --bundle --platform=node --format=esm --target=node18 \
  --legal-comments=inline --outfile=csp-meta.bundle.mjs
```

- Each page's policy is built from what the page itself loads: hashes for its own inline
  scripts, and the outside hosts it uses. Running it twice changes nothing.
- Everything starts closed (`default-src 'none'`). Media, workers, frames, forms, a web
  manifest and outside images are only allowed on pages whose code uses them; a page that
  loads a script file the tool can't read keeps those open, to be safe.
- Inline event handlers get their own rule (`script-src-attr`): `'none'` when a page has
  none, or hashes of the exact handlers it has. A page whose code builds handlers from
  changing text falls back to `'unsafe-inline'` for scripts; the run lists those pages.
- The referrer tag is `same-origin`: other sites see no address from these pages.
- Pages that already carry their own Content-Security-Policy are left alone.
- `csp-report.js` (copy it to the site root) sends blocked loads to Finister Guard's
  `/csp-report` collector, which keeps reports only for the owner's own sites.
- A meta policy can't set frame-ancestors, report-uri/report-to or sandbox, and GitHub Pages
  can't send HSTS subdomain coverage, X-Content-Type-Options, X-Frame-Options or
  Permissions-Policy at all.

Finister Guard checks the 12 newest pages from the sitemap each weekday and flags any
that are missing the tags.
