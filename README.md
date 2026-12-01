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

All routes except `/v1/health` need `Authorization: Bearer <runner key>`.

| Route | What it does |
| - | - |
| `GET /v1/health` | Up check and tool count |
| `GET /v1/tools?q=&set=` | Search or list tools |
| `GET /v1/tools/{id}` | One tool: schemas, example, specs |
| `POST /v1/tools/{id}/run` | Run a tool; the body is its JSON input |
| `POST /mcp` | MCP (Streamable HTTP, stateless): `search_tools`, `describe_tool`, `run_tool` |

A run answers `{ ok, tool, version, result, ms, credit }`. Input is checked against the tool's input schema before it runs, and the answer against its output schema.

Limits: 2 s per run, 1 MB per request (5 MB for tools that take file bytes), 1 MB per answer, 60 runs a minute and 5,000 a day per key (counted per running copy for now).

Logs hold only the tool id, status, time, answer size, error code and a short key label. Never inputs, answers or keys.

## Keys

Set on the Neon function's environment:

- `RUNNER_KEY`: one or more keys, comma separated.
- `RUNNER_KEY_SHA256`: hex SHA-256 hashes of keys, comma separated (so a key can be allowed without storing it).

With neither set, only `/v1/health` answers.

## Add a suite

1. Save the published page as `pages/setNN.html` (outside the repo is fine).
2. `npm run extract -- <pages dir>`
3. `npm test`
4. `npm run build`, then deploy `dist/function.zip` to the Neon function.

## Connect an AI client

Gemini CLI (`~/.gemini/settings.json`):

```json
{ "mcpServers": { "finister": { "httpUrl": "https://<function url>/mcp", "headers": { "Authorization": "Bearer <runner key>" } } } }
```

Claude Code: `claude mcp add --transport http finister https://<function url>/mcp --header "Authorization: Bearer <runner key>"`
