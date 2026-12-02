-- The runner team (src/team.mjs): ten runners, a lead, a supervisor and a manager. Each round is one row in
-- runner_team_round with the manager's report, plus one row per tool in runner_team_result. Only the last
-- 200 rounds are kept. Safe to run again.
--
-- Latest report:      select * from runner_team_report;
-- Each runner's work: select * from runner_team_runners;
-- Problems:           select * from runner_team_problems;
--
-- A round runs only when someone asks for one (POST /v1/team/run with an owner key), or on the hourly tick
-- once on_tick is turned on here. It starts off:
--   update runner_team_setting set on_tick = true, updated_at = now();

create table if not exists public.runner_team_setting (
  id         int primary key default 1 check (id = 1),
  on_tick    boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.runner_team_setting (id) values (1) on conflict (id) do nothing;

create table if not exists public.runner_team_round (
  id          bigserial primary key,
  started_at  timestamptz not null,
  finished_at timestamptz not null default now(),
  trigger     text not null check (trigger in ('tick', 'manual')),
  ok          boolean not null,
  report      text not null,
  passed      int not null,
  failed      int not null,
  runnable    int not null,
  ms          int not null,
  lead        jsonb not null,  -- which runner got which tools, and what is still waiting
  supervisor  jsonb not null,  -- per-runner checks, problems, newly failing, fixed, slow
  manager     jsonb not null   -- the report and its totals
);

create table if not exists public.runner_team_result (
  round_id bigint not null references public.runner_team_round(id) on delete cascade,
  runner   smallint not null check (runner between 1 and 50),
  tool_id  text not null,
  status   text not null check (status in ('passed', 'failed', 'untested')),
  error    text,
  ms       int,
  ms2      int,
  primary key (round_id, tool_id)
);
create index if not exists runner_team_result_tool on public.runner_team_result (tool_id, round_id desc);

create or replace view public.runner_team_report as
  select id as round, finished_at, trigger, ok, passed, failed, runnable, round(ms / 1000.0, 1) as seconds, report
  from public.runner_team_round order by id desc;

create or replace view public.runner_team_runners as
  select r.id as round, (x->>'runner')::int as runner, (x->>'assigned')::int as assigned, (x->>'passed')::int as passed,
         (x->>'failed')::int as failed, (x->>'ms')::int as lane_ms, x->'slowest'->>'tool' as slowest_tool,
         (x->'slowest'->>'ms')::int as slowest_ms, (x->>'ok')::boolean as ok
  from public.runner_team_round r, jsonb_array_elements(r.supervisor->'perRunner') x
  where r.id = (select max(id) from public.runner_team_round)
  order by runner;

create or replace view public.runner_team_problems as
  select r.id as round, p->>'kind' as kind, (p->>'runner')::int as runner, p->>'tool' as tool, p->>'error' as error
  from public.runner_team_round r, jsonb_array_elements(r.supervisor->'problems') p
  where r.id = (select max(id) from public.runner_team_round);

-- Saves one round and its results, keeps the last 200 rounds, returns the round id.
create or replace function public.runner_team_record(p jsonb) returns bigint language plpgsql as $$
declare rid bigint;
begin
  insert into public.runner_team_round (started_at, trigger, ok, report, passed, failed, runnable, ms, lead, supervisor, manager)
  values ((p->>'startedAt')::timestamptz, p->>'trigger', (p->'manager'->>'ok')::boolean, p->'manager'->>'report',
          (p->'manager'->>'passed')::int, (p->'manager'->>'failed')::int, (p->'manager'->>'runnable')::int, (p->'manager'->>'ms')::int,
          p->'lead', p->'supervisor', p->'manager')
  returning id into rid;
  insert into public.runner_team_result (round_id, runner, tool_id, status, error, ms, ms2)
  select rid, (x->>'runner')::smallint, x->>'id', x->>'status', x->>'error', (x->>'ms')::int, (x->>'ms2')::int
  from jsonb_array_elements(p->'results') x;
  delete from public.runner_team_round where id <= rid - 200;
  return rid;
end $$;

-- What the next round needs from the last one: the tools that failed and each tool's time.
create or replace function public.runner_team_last() returns jsonb language sql stable as $$
  select coalesce((select jsonb_build_object(
      'round', r.id, 'trigger', r.trigger, 'at', r.finished_at,
      'failing', coalesce((select jsonb_agg(tool_id) from public.runner_team_result where round_id = r.id and status = 'failed'), '[]'),
      'ms', coalesce((select jsonb_object_agg(tool_id, greatest(coalesce(ms, 0), coalesce(ms2, 0))) from public.runner_team_result where round_id = r.id), '{}'))
    from public.runner_team_round r order by r.id desc limit 1), 'null'::jsonb);
$$;
