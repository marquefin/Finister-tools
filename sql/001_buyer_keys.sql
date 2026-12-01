-- Per-buyer runner keys: one key per paying buyer, stored only as a SHA-256 hash, with a plan, a credit
-- balance, active/revoked status and usage counts. Safe to run more than once; it creates and replaces
-- only the objects below and never drops or changes existing tables or data.
-- Finister Global Trust, founder Marque Treyvaughn Finister.
--
-- Everyday use (Neon console, SQL Editor, branch main):
--   Issue:   select * from runner_issue_key('Buyer name or email', 'starter');   -- the key is shown once
--   Revoke:  select runner_revoke_key('<label>', 'reason');
--   Credits: select runner_add_credits('<label>', 5000, '$10 credit pack');
--   See all: select * from runner_buyer_keys;

create extension if not exists pgcrypto;

-- Plans and their monthly credits (one tool run costs 1 credit).
create table if not exists public.runner_plan (
  plan            text primary key check (plan ~ '^[a-z][a-z0-9_-]{0,30}$'),
  monthly_credits bigint not null check (monthly_credits >= 0),
  price_usd_month numeric(8,2) not null default 0 check (price_usd_month >= 0),
  note            text
);
insert into public.runner_plan (plan, monthly_credits, price_usd_month, note) values
  ('free',      100,    0, 'Free key'),
  ('starter',   5000,   9, 'Starter, $9 a month'),
  ('builder',   50000,  29, 'Builder, $29 a month'),
  ('pro',       250000, 99, 'Pro, $99 a month'),
  ('credits',   0,      0, 'No monthly credits, credit packs only')
on conflict (plan) do nothing;

create table if not exists public.runner_buyer_key (
  id             bigserial primary key,
  key_hash       text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  label          text not null unique check (label ~ '^[0-9a-f]{8}$'),  -- first 8 hex of the hash, safe to show
  buyer          text not null check (length(btrim(buyer)) between 1 and 200),
  plan           text not null references public.runner_plan (plan),
  status         text not null default 'active' check (status in ('active', 'revoked')),
  credit_balance bigint not null default 0 check (credit_balance >= 0),  -- prepaid credits from packs, never expire
  period_anchor  timestamptz not null default now(),                    -- monthly credits renew on this day each month
  period_start   timestamptz not null default now(),
  period_used    bigint not null default 0 check (period_used >= 0),
  calls_total    bigint not null default 0,
  credits_total  bigint not null default 0,
  last_used_at   timestamptz,
  expires_at     timestamptz,                                           -- null: no end date
  external_ref   text,                                                  -- e.g. a PayPal subscription or order id
  note           text,
  created_at     timestamptz not null default now(),
  revoked_at     timestamptz,
  revoked_reason text
);

-- Every credit added or taken back by hand, for matching against payments.
create table if not exists public.runner_buyer_credit_log (
  id           bigserial primary key,
  key_id       bigint not null references public.runner_buyer_key (id),
  at           timestamptz not null default now(),
  delta        bigint not null,
  reason       text not null,
  external_ref text
);

-- Whole months from a key's anchor to now, and the start of the current and the next monthly period.
create or replace function public.runner_period_months(p_anchor timestamptz, p_now timestamptz default now())
returns int language sql stable as $$
  select case when p_now < p_anchor then 0
    else (extract(year from age(p_now, p_anchor)) * 12 + extract(month from age(p_now, p_anchor)))::int end
$$;
create or replace function public.runner_period_start(p_anchor timestamptz, p_now timestamptz default now())
returns timestamptz language sql stable as $$
  select p_anchor + make_interval(months => public.runner_period_months(p_anchor, p_now))
$$;
create or replace function public.runner_period_next(p_anchor timestamptz, p_now timestamptz default now())
returns timestamptz language sql stable as $$
  select p_anchor + make_interval(months => public.runner_period_months(p_anchor, p_now) + 1)
$$;

-- A key's state as the runner and the buyer see it. Never includes the hash.
create or replace function public.runner_key_json(k public.runner_buyer_key)
returns jsonb language sql stable as $$
  with p as (select monthly_credits from public.runner_plan where plan = k.plan),
       s as (select public.runner_period_start(k.period_anchor) as start)
  select jsonb_build_object(
    'label', k.label, 'plan', k.plan, 'status', k.status,
    'monthlyCredits', p.monthly_credits,
    'monthlyUsed', case when s.start > k.period_start then 0 else k.period_used end,
    'monthlyLeft', greatest(p.monthly_credits - case when s.start > k.period_start then 0 else k.period_used end, 0),
    'balance', k.credit_balance,
    'renews', public.runner_period_next(k.period_anchor),
    'expiresAt', k.expires_at,
    'calls', k.calls_total)
  from p, s
$$;

-- Looks a key up by its hash, without charging. code: null when usable, else E_UNKNOWN_KEY, E_KEY_REVOKED, E_KEY_EXPIRED.
create or replace function public.runner_key_status(p_hash text)
returns jsonb language plpgsql stable as $$
declare k public.runner_buyer_key;
begin
  select * into k from public.runner_buyer_key where key_hash = lower(p_hash);
  if not found then return jsonb_build_object('ok', false, 'code', 'E_UNKNOWN_KEY'); end if;
  if k.status <> 'active' then return jsonb_build_object('ok', false, 'code', 'E_KEY_REVOKED', 'key', public.runner_key_json(k)); end if;
  if k.expires_at is not null and k.expires_at <= now() then return jsonb_build_object('ok', false, 'code', 'E_KEY_EXPIRED', 'key', public.runner_key_json(k)); end if;
  return jsonb_build_object('ok', true, 'code', null, 'key', public.runner_key_json(k));
end $$;

-- Charges one run. Monthly credits are used first, then the prepaid balance. Refuses (and charges nothing)
-- when the key is unknown, revoked, expired, or has too few credits. Atomic: the key row is locked.
create or replace function public.runner_charge(p_hash text, p_credits bigint default 1)
returns jsonb language plpgsql as $$
declare k public.runner_buyer_key; allowance bigint; ps timestamptz; used bigint; mleft bigint; from_m bigint; from_b bigint;
begin
  if p_credits is null or p_credits < 0 or p_credits > 1000000 then raise exception 'credits must be between 0 and 1000000'; end if;
  select * into k from public.runner_buyer_key where key_hash = lower(p_hash) for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'E_UNKNOWN_KEY'); end if;
  if k.status <> 'active' then return jsonb_build_object('ok', false, 'code', 'E_KEY_REVOKED'); end if;
  if k.expires_at is not null and k.expires_at <= now() then return jsonb_build_object('ok', false, 'code', 'E_KEY_EXPIRED'); end if;
  select monthly_credits into allowance from public.runner_plan where plan = k.plan;
  ps := public.runner_period_start(k.period_anchor);
  used := case when ps > k.period_start then 0 else k.period_used end;
  mleft := greatest(allowance - used, 0);
  if mleft + k.credit_balance < p_credits then
    update public.runner_buyer_key set period_start = greatest(ps, period_start), period_used = used where id = k.id;
    return jsonb_build_object('ok', false, 'code', 'E_NO_CREDITS', 'monthlyLeft', mleft, 'balance', k.credit_balance,
      'renews', public.runner_period_next(k.period_anchor));
  end if;
  from_m := least(p_credits, mleft);
  from_b := p_credits - from_m;
  update public.runner_buyer_key set
    period_start = greatest(ps, period_start), period_used = used + from_m, credit_balance = credit_balance - from_b,
    calls_total = calls_total + 1, credits_total = credits_total + p_credits, last_used_at = now()
  where id = k.id;
  return jsonb_build_object('ok', true, 'label', k.label, 'plan', k.plan, 'fromMonthly', from_m, 'fromBalance', from_b,
    'periodStart', greatest(ps, k.period_start), 'monthlyLeft', mleft - from_m, 'balance', k.credit_balance - from_b);
end $$;

-- Gives back a charge when the runner failed (time-out, crash). Monthly credits come back only within the
-- same period. Never touches a key that was revoked in between.
create or replace function public.runner_refund(p_hash text, p_from_monthly bigint, p_from_balance bigint, p_period_start timestamptz)
returns boolean language plpgsql as $$
declare k public.runner_buyer_key;
begin
  if p_from_monthly < 0 or p_from_balance < 0 or p_from_monthly + p_from_balance > 1000000 then raise exception 'bad refund'; end if;
  select * into k from public.runner_buyer_key where key_hash = lower(p_hash) for update;
  if not found then return false; end if;
  update public.runner_buyer_key set
    period_used = case when period_start = p_period_start then greatest(period_used - p_from_monthly, 0) else period_used end,
    credit_balance = credit_balance + p_from_balance,
    calls_total = greatest(calls_total - 1, 0),
    credits_total = greatest(credits_total - p_from_monthly - p_from_balance, 0)
  where id = k.id;
  return true;
end $$;

-- Issues a key for a buyer. Returns the key ONCE; only its hash is stored. Copy it to the buyer then.
create or replace function public.runner_issue_key(
  p_buyer text, p_plan text default 'starter', p_credits bigint default 0,
  p_expires_at timestamptz default null, p_external_ref text default null, p_note text default null)
returns table (key text, label text, key_id bigint, plan text, monthly_credits bigint, credit_balance bigint)
language plpgsql as $$
declare v_key text; v_hash text; v_id bigint; v_monthly bigint; tries int := 0;
begin
  if p_buyer is null or length(btrim(p_buyer)) = 0 then raise exception 'name the buyer'; end if;
  select r.monthly_credits into v_monthly from public.runner_plan r where r.plan = p_plan;
  if not found then raise exception 'unknown plan %; see select * from runner_plan', p_plan; end if;
  if p_credits is null or p_credits < 0 then raise exception 'credits must be 0 or more'; end if;
  loop
    v_key := 'fin_' || encode(public.gen_random_bytes(32), 'hex');
    v_hash := encode(public.digest(v_key, 'sha256'), 'hex');
    begin
      insert into public.runner_buyer_key (key_hash, label, buyer, plan, credit_balance, expires_at, external_ref, note)
      values (v_hash, left(v_hash, 8), btrim(p_buyer), p_plan, p_credits, p_expires_at, p_external_ref, p_note)
      returning id into v_id;
      exit;
    exception when unique_violation then
      tries := tries + 1;
      if tries > 5 then raise; end if;
    end;
  end loop;
  if p_credits > 0 then
    insert into public.runner_buyer_credit_log (key_id, delta, reason, external_ref) values (v_id, p_credits, 'issued with key', p_external_ref);
  end if;
  return query select v_key, left(v_hash, 8), v_id, p_plan, v_monthly, p_credits;
end $$;

-- Cuts a key off at once. The runner refuses it on the next run.
create or replace function public.runner_revoke_key(p_label text, p_reason text default null)
returns text language plpgsql as $$
declare n int;
begin
  update public.runner_buyer_key set status = 'revoked', revoked_at = now(), revoked_reason = p_reason
  where label = lower(btrim(p_label)) and status = 'active';
  get diagnostics n = row_count;
  if n = 0 then
    if exists (select 1 from public.runner_buyer_key where label = lower(btrim(p_label))) then return 'already revoked'; end if;
    raise exception 'no key with label %', p_label;
  end if;
  return 'revoked';
end $$;

-- Adds prepaid credits (for example a $10 credit pack) to a key.
create or replace function public.runner_add_credits(p_label text, p_credits bigint, p_reason text, p_external_ref text default null)
returns bigint language plpgsql as $$
declare v_id bigint; v_bal bigint;
begin
  if p_credits is null or p_credits <= 0 or p_credits > 100000000 then raise exception 'credits must be between 1 and 100000000'; end if;
  if p_reason is null or length(btrim(p_reason)) = 0 then raise exception 'give a reason, e.g. ''$10 credit pack'''; end if;
  update public.runner_buyer_key set credit_balance = credit_balance + p_credits
  where label = lower(btrim(p_label)) returning id, credit_balance into v_id, v_bal;
  if v_id is null then raise exception 'no key with label %', p_label; end if;
  insert into public.runner_buyer_credit_log (key_id, delta, reason, external_ref) values (v_id, p_credits, p_reason, p_external_ref);
  return v_bal;
end $$;

-- Every buyer key with its usage. No hashes, no keys.
create or replace view public.runner_buyer_keys as
select k.id, k.label, k.buyer, k.plan, k.status,
  (public.runner_key_json(k) ->> 'monthlyCredits')::bigint as monthly_credits,
  (public.runner_key_json(k) ->> 'monthlyUsed')::bigint    as monthly_used,
  (public.runner_key_json(k) ->> 'monthlyLeft')::bigint    as monthly_left,
  k.credit_balance, k.calls_total, k.credits_total, k.last_used_at,
  (public.runner_key_json(k) ->> 'renews')::timestamptz    as renews,
  k.expires_at, k.external_ref, k.note, k.created_at, k.revoked_at, k.revoked_reason
from public.runner_buyer_key k
order by k.id;
