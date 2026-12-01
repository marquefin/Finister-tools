# Finister tools runner

One address that runs any Finister calculator by its tool id, and an MCP door so Claude, Gemini and other AI clients can find and call the tools by name.

Finister Global Trust, founder Marque Treyvaughn Finister.

## What is here

- `tools/setNN.cjs`: each suite's engine and tool layer, copied unchanged from its published page by `scripts/extract.mjs`. Each set loads into its own private scope.
- `catalog/setNN.json`: each suite's manifest (names, schemas, example input and output), from the same page.
- `src/runner.mjs`: the HTTP routes and the MCP door.
- `src/index.mjs`: the Neon Functions entry (`export default { fetch }`).
- `test/`: every catalog example run through the code, then through the HTTP routes and MCP.

## Routes

Live address (pilot): `https://br-sweet-glade-bdk1d7x0-tools.compute.c-8.us-east-2.aws.neon.tech`

All routes except `/`, `/v1/health` and `/v1/selftest` need `Authorization: Bearer <runner key>`.

| Route | What it does |
| - | - |
| `GET /v1/health` | Up check and tool count |
| `GET /v1/selftest` | Runs every catalog example and reports passed and failed (no inputs shown) |
| `GET /v1/tools?q=&set=` | Search or list tools |
| `GET /v1/tools/{id}` | One tool: schemas, example, specs |
| `POST /v1/tools/{id}/run` | Run a tool; the body is its JSON input |
| `POST /mcp` | MCP (Streamable HTTP, stateless): `search_tools`, `describe_tool`, `run_tool` |

A run answers `{ ok, tool, version, result, ms, credit }`. Input is checked against the tool's input schema before it runs, and the answer against its output schema.

Limits: 2 s per run, 1 MB per request (5 MB for tools that take file bytes), 1 MB per answer, 60 runs a minute and 5,000 a day per key (counted per running copy for now).

Logs hold only the tool id, status, time, answer size, error code and a short key label. Never inputs, answers or keys.

## Keys

The function only stores SHA-256 hashes of keys, in its environment:

- `RUNNER_KEY_SHA256`: hex SHA-256 hashes of keys, comma separated.
- `RUNNER_KEY`: plain keys, comma separated (works, but keeps the key in the environment).

With neither set, only `/`, `/v1/health` and `/v1/selftest` answer.

The pilot key was made inside the Neon database, so it never passed through a chat or a log. To read it, open the Neon console, pick the project, open the SQL Editor on branch `br-sweet-glade-bdk1d7x0` and run `select label, key from runner_key;`.

To add a key: `insert into runner_key (label, key) values ('<who>', 'fin_' || encode(gen_random_bytes(32), 'hex')) returning encode(sha256(convert_to(key, 'UTF8')), 'hex');`, add that hash to `RUNNER_KEY_SHA256` (comma separated) and redeploy. To retire a key, take its hash out and redeploy.

## Add a suite or ship a change

1. Save the published page as `pages/setNN.html` (outside the repo is fine).
2. `npm run extract -- <pages dir>`
3. `npm test`
4. `npm run build`. This writes `dist/parts/` (the packed runner) and `dist/loader.zip` (the small entry that Neon runs).
5. `DATABASE_URL=<the branch's connection string> node scripts/upload-parts.mjs`. It stores the parts in the `runner_bundle` table and prints the new `RUNNER_BUNDLE_SHA256`.
6. Deploy `dist/loader.zip` to the `tools` function with `RUNNER_BUNDLE_SHA256` set to that hash (keep `RUNNER_KEY_SHA256`). The loader checks the hash before it runs anything, so a half-uploaded bundle never runs.
7. Check `/v1/selftest` shows every example passing.

## Connect an AI client

Gemini CLI (`~/.gemini/settings.json`):

```json
{ "mcpServers": { "finister": { "httpUrl": "https://<function url>/mcp", "headers": { "Authorization": "Bearer <runner key>" } } } }
```

Claude Code: `claude mcp add --transport http finister https://<function url>/mcp --header "Authorization: Bearer <runner key>"`
