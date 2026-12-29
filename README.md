# Finister tools runner

One address that runs any Finister calculator by its tool id, and an MCP door so Claude, Gemini and other AI clients can find and call the tools by name.

Finister Global Trust, founder Marque Treyvaughn Finister.

## How it fits together

- **The tool list** is the `finister_tools` table in the runner's own Neon database (project `snowy-term-17850880`, branch `br-sweet-glade-bdk1d7x0`). Names, schemas and examples come from there, so a row added by a builder lists and describes within a minute, with no deploy.
- **The tool code** is each link-ready page's own scripts, packed into `pages/<page id>.json` in this repository. The `runner_pages` table pins each page to a commit and the file's SHA-256; the runner only runs code that matches its pin.
- **The runner** (`src/`) runs every page's scripts in a private context shaped like a browser window (`src/page-host.cjs`), so each tool calls the very same engine as its page. When it loads, and whenever the table or the pins change, it runs every row's example and writes the result to `runner_status`, `runner_error` and `runner_checked_at`. `test_status` stays the builder's own page test.
- **Copies:** a row whose `copy_of` names another tool runs that tool's code. Every id still lists and describes on its own (with `copyOf`), but the code is loaded, tested and fixed once.

Progress: `select * from finister_tools_progress;` (toward 3,000) and `select * from finister_runner_progress;` (what the runner has passed).

## Routes

Live address: `https://br-sweet-glade-bdk1d7x0-tools.compute.c-8.us-east-2.aws.neon.tech`

All routes except `/`, `/v1/health`, `/v1/selftest`, `/v1/selftest/keyed` and `/v1/paypal/webhook` need `Authorization: Bearer <runner key>`.

| Route | What it does |
| - | - |
| `GET /v1/health` | Up check: tools listed, runnable and passing |
| `GET /v1/selftest` | Counts from the last example run, failing ids, page load state (no inputs shown) |
| `GET /v1/usage` | The calling key's plan and credits left (owner keys show as unmetered) |
| `GET /v1/selftest/keyed` | Calls this runner's own public address the way an AI client would, with a key it reads from the database, and reports each step's status (the key is never shown) |
| `GET /v1/tools?q=&set=` | Search or list tools |
| `GET /v1/tools/{id}` | One tool: schemas, example, specs, whether it runs here and its last test |
| `POST /v1/tools/{id}/run` | Run a tool; the body is its JSON input |
| `POST /v1/paypal/webhook` | PayPal payment notifications (no key; each one is checked with PayPal first) |
| `POST /mcp` | MCP (Streamable HTTP, stateless): `search_tools`, `describe_tool`, `run_tool` |

A run answers `{ ok, tool, version, result, ms, credit }`. Input is checked against the tool's input schema before it runs, and the answer against its output schema. A listed tool whose page isn't pinned yet answers `409 E_NOT_RUNNABLE`.

Limits: 2 s per run, 1 MB per request (5 MB for tools whose input carries base64 bytes), 1 MB per answer, 60 runs a minute and 5,000 a day per key (counted per running copy for now).

Logs hold only the tool id, status, time, answer size, error code and a short key label. Never inputs, answers or keys.

## Keys

Keys live only in the `runner_key` table. The runner reads their SHA-256 hashes (refreshed every minute), never shows a key, and compares in constant time. `RUNNER_KEY_SHA256` in the function's environment can add hashes too.

To read a key: Neon console, SQL Editor on branch `br-sweet-glade-bdk1d7x0`: `select label, key from runner_key;`

To add one: `insert into runner_key (label, key) values ('<who>', 'fin_' || encode(gen_random_bytes(32), 'hex'));` It works within a minute. To retire one, delete its row (and take its hash out of `RUNNER_KEY_SHA256` if it is there).

### Buyer keys

Every buyer gets their own key. Only its SHA-256 hash is stored (table `runner_buyer_key`, set up by `sql/001_buyer_keys.sql`), with a plan, a credit balance, an on/off status and usage counts. Each tool run costs a buyer 1 credit: the plan's monthly credits first, then the balance from credit packs. Listing, searching and describing tools are free. A run the runner itself fails (timeout, crash, oversized or malformed answer) is given back. Owner keys in `runner_key` stay unmetered.

Plans (`runner_plan`): free 100 credits a month, starter 5,000, builder 50,000, pro 250,000, and `credits` (no monthly credits, packs only). Monthly credits renew on the day of the month the key was made.

In the Neon SQL Editor on branch `br-sweet-glade-bdk1d7x0`:

- Make a key: `select * from runner_issue_key('Buyer name or email', 'starter');` The `key` column is shown this once and never stored, so copy it to the buyer then. Keep the `label` to manage the key later.
- Add credits (a $10 pack is 5,000): `select runner_add_credits('<label>', 5000, '$10 credit pack');`
- Turn a key off: `select runner_revoke_key('<label>', 'reason');` Its next run is refused.
- See every key and what's left: `select * from runner_buyer_keys;`

A buyer can check their own credits with `GET /v1/usage`. Errors: 401 unknown key, 402 `E_NO_CREDITS`, 403 `E_KEY_REVOKED` or `E_KEY_EXPIRED`, 503 if keys can't be checked (the runner refuses rather than runs free).

### PayPal payments

`POST /v1/paypal/webhook` takes PayPal's notifications and updates buyer keys (tables and functions in `sql/002_paypal.sql`). Every notification is first checked with PayPal's own verify-webhook-signature API; one PayPal doesn't confirm changes nothing. Each notification is applied once, even if PayPal sends it again.

It stays off (answers 503) until the PayPal app's Client ID, Secret and Webhook ID are set. The easy way is the Neon SQL Editor (table from `sql/003_paypal_setting.sql`; live PayPal by default, works within a minute):

```sql
insert into runner_paypal_setting (client_id, client_secret, webhook_id) values ('<Client ID>', '<Secret>', '<Webhook ID>')
on conflict (id) do update set client_id = excluded.client_id, client_secret = excluded.client_secret, webhook_id = excluded.webhook_id, updated_at = now();
```

Or set `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID` and `PAYPAL_ENV=live` in the function's environment, which wins over the table. In the PayPal app, point a webhook at the live address above plus `/v1/paypal/webhook`, with the `BILLING.SUBSCRIPTION.*` and `PAYMENT.CAPTURE.COMPLETED`, `REFUNDED` and `REVERSED` events.

What it does:

- Subscriptions: each PayPal plan is linked to a runner plan once: `insert into runner_paypal_plan (paypal_plan_id, plan) values ('P-...', 'starter');` A new subscription is recorded and waits for a key: `select * from runner_paypal_subscription where key_id is null;` then `select * from runner_paypal_issue_key('I-...', 'Buyer name or email');` (the key is shown once). A checkout that passes an existing key's label as `custom_id` upgrades that key instead. A suspended, cancelled or expired subscription moves its key to `credits`; reactivating moves it back.
- Credit packs: a completed USD payment whose amount matches `runner_paypal_pack` ($10 = 5,000) and whose `custom_id` is a key label adds the credits. A refund or reversal takes them back, once, as far as the balance allows.
- See what came in: `select * from runner_paypal_event order by received_at desc limit 20;`

Not built yet: the checkout page buyers pay on, and sending a new key to the buyer automatically.

## Add pages (the sync)

1. Save each link-ready page's HTML anywhere (for example `/mnt/project-files/dev-suites/pages/`). It needs no rows in `finister_tools`: the hourly tick adds them from the page's manifest.
2. `node scripts/sync.mjs --push <folder or files>`. It packs each page, runs every example in the page's manifest through the packed code, keeps only pages where all pass, and commits and pushes `pages/` with `pages/index.json`.
3. That's all. A Neon trigger calls `/v1/tick` every hour: it pins every page `pages/index.json` on main lists (new or changed) to main's commit and the file's SHA-256, adds a row for each tool of a pinned page that isn't listed yet (up to 40 pages an hour, never changing a row that exists), tests every row's example, runs the keyed end-to-end check and records the result in `runner_checks`. To make a page live at once, run the `dist/sync.sql` the script also writes.

Latest tick: `select at, ok, detail from runner_checks order by id desc limit 1;`

## Ship a runner change

1. `npm test`, then `npm run build`. This writes `release/runner.mjs` and prints its `RUNNER_BUNDLE_SHA256`.
2. Commit and push `release/runner.mjs`.
3. Deploy `dist/loader.zip` to the `tools` function with `RUNNER_BUNDLE_SHA256`, `RUNNER_BUNDLE_COMMIT` (that commit) and `RUNNER_BUILD`. The loader fetches the file at that commit and runs it only if the hash matches.
4. Check `/v1/selftest` and `/v1/selftest/keyed`.

## Connect an AI client

Gemini CLI (`~/.gemini/settings.json`):

```json
{ "mcpServers": { "finister": { "httpUrl": "https://<function url>/mcp", "headers": { "Authorization": "Bearer <runner key>" } } } }
```

Claude Code: `claude mcp add --transport http finister https://<function url>/mcp --header "Authorization: Bearer <runner key>"`
