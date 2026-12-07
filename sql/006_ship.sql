-- Finister Global Trust Ship: the orchestration layer over Guard, Assistant, Sailor, Soldier and the runner team.
-- Additive only: new tables and one runner key row. Nothing existing is changed.
-- Finister Global Trust, founder Marque Treyvaughn Finister.

-- Pinned calculator page code, mirrored from the public repository at each page's pinned commit by the
-- ship function, so the Ship page can run calculators in the browser. The page checks each file's SHA-256
-- against runner_pages before it runs anything.
create table if not exists public.ship_page_code (
  path text primary key,
  sha256 text not null,
  commit text not null,
  code text not null,
  bytes int not null,
  fetched_at timestamptz not null default now()
);

-- Which calculators each agent reaches for first. Synced from agents/<agent>.json in the repository
-- (source 'manifest') and from naming rules (source 'rule'). Agents can still search the whole catalog.
create table if not exists public.ship_agent_tools (
  agent text not null check (agent in ('guard','assistant','sailor','soldier','ship')),
  tool_id text not null,
  why text,
  source text not null default 'manifest',
  added_at timestamptz not null default now(),
  primary key (agent, tool_id)
);

-- Orders the Ship page (or its captain brain) gives the server. The ship function works the queue on its
-- schedule. Kinds: team_round (one runner team round), status (runner health snapshot), sync (page code and
-- agent manifests), run_tool (run one calculator on the runner).
create table if not exists public.ship_orders (
  id bigserial primary key,
  kind text not null check (kind in ('team_round','status','sync','run_tool')),
  args jsonb,
  requested_by text not null default 'ship page',
  requested_at timestamptz not null default now(),
  status text not null default 'queued' check (status in ('queued','running','done','failed','refused')),
  started_at timestamptz,
  finished_at timestamptz,
  result jsonb,
  summary text
);
create index if not exists ship_orders_queued on public.ship_orders (requested_at) where status = 'queued';

-- Captain's log: one line per scheduled watch that did something.
create table if not exists public.ship_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  kind text not null,
  ok boolean not null,
  summary text,
  detail jsonb
);

-- The Ship's own runner key. Generated here; it never leaves the database.
insert into public.runner_key (label, key)
select 'Finister Ship', 'fin_' || encode(gen_random_bytes(32), 'hex')
where not exists (select 1 from public.runner_key where label = 'Finister Ship');
