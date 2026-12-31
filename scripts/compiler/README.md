# Calculator Compiler catalog

Rebuilds what the [Calculator Compiler](https://marquefin.github.io/Finister-tools/compiler/) searches and runs:
`compiler/catalog.json` and the pinned page copies in `compiler/p/` on the gh-pages branch. It also corrects the
calculator count in the compiler box on the site's home page and in `llms.txt`.

Run it on this branch after a new set is on main and published, with a checkout of gh-pages:

```
node scripts/compiler/build-catalog.mjs <gh-pages dir> --status status.json
node scripts/site-csp/csp-meta.bundle.mjs <gh-pages dir>
node scripts/compiler/build-catalog.mjs <gh-pages dir> --status status.json --check   # exit 1 if out of date
```

`status.json` is the runner's own result for each tool. In Neon (project `snowy-term-17850880`, read only):

```sql
select json_object_agg(tool_id, runner_status) from public.finister_tools;
```

Save that one JSON object as the file. Without `--status`, every tool keeps the status it has in the present
catalog, and new tools show as "Not in the runner list yet".

## What goes in

- Every page in `pages/*.json` and every tool in its manifest. A calculator that is on the site but not packed for
  the runner is not in the compiler.
- An id that two pages carry goes in once, from the page the id is named after, otherwise from the first page.
- `st`: `passed` or `failed` from the runner, `notlisted` when the runner has no row for the tool yet.
- `a`: the agents named in the tool's manifest, plus the agents in `agents/*.json` that list the tool.
- `h`: the SHA-256 of the page copy. The compiler refuses a copy that doesn't match, so never change a file in
  `compiler/p/` without running this.

Page copies that are no longer in `pages/` are removed. Running it twice changes nothing.
