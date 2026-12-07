# Finister Global Trust Ship

The Ship ties the fleet together: five AI brains (Captain, Guard, Soldier, Sailor, Assistant) over every Finister calculator, and an orders queue for the runner team.

- `page/index.html` is the Ship console, published as a private page. Its brains think with Claude inside the page (the `sample` capability) and read the database through the owner's Neon connection. Calculators run in a sandboxed frame in the browser, from page copies in `ship_page_code` that are checked against the runner's pinned SHA-256 before they run.
- `index.mjs` is the `ship` Neon function. On its watch it works queued `ship_orders` (status, sync, team_round at most once per 50 minutes, run_tool), copies pinned calculator pages into `ship_page_code` 40 at a time, and refreshes each brain's calculator list in `ship_agent_tools` from `agents/<agent>.json` plus naming rules, so new sets slot in without code changes.
- `../sql/006_ship.sql` creates the Ship's tables and its own runner key row. The key lives only in Neon.

Finister Global Trust, founder Marque Treyvaughn Finister.
