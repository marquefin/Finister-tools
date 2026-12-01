-- PayPal payments -> buyer keys. Applied after 001_buyer_keys.sql. Safe to run again.
-- The runner's POST /v1/paypal/webhook checks each notification with PayPal first, then calls
-- runner_paypal_apply(event). Every change happens in that one call, so a retried notification is applied once.
--
-- Everyday use (Neon SQL Editor, branch br-sweet-glade-bdk1d7x0):
--   Link a PayPal plan to a runner plan, once per plan you make in PayPal:
--     insert into runner_paypal_plan (paypal_plan_id, plan) values ('P-...', 'starter');
--   See subscriptions waiting for a key, then make that buyer's key (the key is shown once):
--     select * from runner_paypal_subscription where key_id is null;
--     select * from runner_paypal_issue_key('I-...', 'Buyer name or email');
--   See what came in from PayPal:  select * from runner_paypal_event order by received_at desc limit 20;

create table if not exists public.runner_paypal_plan (
  paypal_plan_id text primary key check (paypal_plan_id ~ '^P-[A-Z0-9]{6,40}$'),
  plan           text not null references public.runner_plan (plan),
  created_at     timestamptz not null default now()
);

-- One-time credit packs, matched by the exact USD amount paid.
create table if not exists public.runner_paypal_pack (
  price_usd  numeric(8,2) primary key check (price_usd > 0),
  credits    bigint not null check (credits > 0),
  note       text
);
insert into public.runner_paypal_pack (price_usd, credits, note) values (10.00, 5000, '$10 credit pack')
on conflict (price_usd) do nothing;

create table if not exists public.runner_paypal_subscription (
  subscription_id text primary key check (subscription_id ~ '^I-[A-Z0-9]{6,40}$'),
  paypal_plan_id  text not null,
  plan            text references public.runner_plan (plan),
  status          text not null,
  key_id          bigint references public.runner_buyer_key (id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table if not exists public.runner_paypal_event (
  event_id    text primary key,
  event_type  text not null,
  resource_id text,
  result      text not null,
  received_at timestamptz not null default now()
);

-- Which runner plan a key should be on, given its subscription's PayPal status.
-- Lapsed subscriptions move the key to 'credits': no monthly credits, but credit packs already bought still work.
create or replace function public.runner_paypal_key_plan(p_status text, p_plan text)
returns text language sql immutable as $$
  select case when p_status = 'ACTIVE' then p_plan else 'credits' end
$$;

create or replace function public.runner_paypal_apply(p_event jsonb)
returns text language plpgsql as $$
declare
  v_id text := p_event ->> 'id';
  v_type text := p_event ->> 'event_type';
  r jsonb := coalesce(p_event -> 'resource', '{}'::jsonb);
  v_res text := r ->> 'id';
  v_result text;
  v_sub public.runner_paypal_subscription;
  v_plan text; v_status text; v_label text; v_key public.runner_buyer_key;
  v_amount numeric; v_credits bigint; v_take bigint; v_cap text; v_key_id bigint;
begin
  if v_id is null or v_type is null then raise exception 'not a PayPal event'; end if;
  insert into public.runner_paypal_event (event_id, event_type, resource_id, result) values (v_id, v_type, v_res, 'pending')
  on conflict (event_id) do nothing;
  if not found then return 'duplicate'; end if;

  if v_type in ('BILLING.SUBSCRIPTION.ACTIVATED', 'BILLING.SUBSCRIPTION.RE-ACTIVATED', 'BILLING.SUBSCRIPTION.UPDATED',
                'BILLING.SUBSCRIPTION.SUSPENDED', 'BILLING.SUBSCRIPTION.CANCELLED', 'BILLING.SUBSCRIPTION.EXPIRED') then
    if v_res is null or v_res !~ '^I-[A-Z0-9]{6,40}$' then v_result := 'bad subscription id';
    else
      select plan into v_plan from public.runner_paypal_plan where paypal_plan_id = r ->> 'plan_id';
      v_status := case v_type when 'BILLING.SUBSCRIPTION.SUSPENDED' then 'SUSPENDED'
                              when 'BILLING.SUBSCRIPTION.CANCELLED' then 'CANCELLED'
                              when 'BILLING.SUBSCRIPTION.EXPIRED' then 'EXPIRED'
                              else coalesce(upper(r ->> 'status'), 'ACTIVE') end;
      insert into public.runner_paypal_subscription (subscription_id, paypal_plan_id, plan, status)
      values (v_res, coalesce(r ->> 'plan_id', ''), v_plan, v_status)
      on conflict (subscription_id) do update set
        paypal_plan_id = coalesce(nullif(excluded.paypal_plan_id, ''), runner_paypal_subscription.paypal_plan_id),
        plan = coalesce(excluded.plan, runner_paypal_subscription.plan),
        status = excluded.status, updated_at = now()
      returning * into v_sub;
      -- A checkout started from an existing key passes that key's label as custom_id: link it (an upgrade).
      v_label := lower(btrim(r ->> 'custom_id'));
      if v_sub.key_id is null and v_label ~ '^[0-9a-f]{8}$' then
        select * into v_key from public.runner_buyer_key where label = v_label and status = 'active';
        if found then update public.runner_paypal_subscription set key_id = v_key.id where subscription_id = v_res returning * into v_sub; end if;
      end if;
      if v_sub.plan is null then v_result := 'unknown PayPal plan, add it to runner_paypal_plan';
      elsif v_sub.key_id is null then v_result := 'recorded, waiting for a key';
      else
        update public.runner_buyer_key set plan = public.runner_paypal_key_plan(v_sub.status, v_sub.plan),
          external_ref = v_res where id = v_sub.key_id;
        v_result := 'key on ' || public.runner_paypal_key_plan(v_sub.status, v_sub.plan);
      end if;
    end if;

  elsif v_type = 'PAYMENT.CAPTURE.COMPLETED' then
    v_label := lower(btrim(r ->> 'custom_id'));
    v_amount := nullif(r #>> '{amount,value}', '')::numeric;
    if (r #>> '{amount,currency_code}') is distinct from 'USD' then v_result := 'not USD, nothing added';
    elsif v_label is null or v_label !~ '^[0-9a-f]{8}$' then v_result := 'no key label on the payment, nothing added';
    else
      select credits into v_credits from public.runner_paypal_pack where price_usd = v_amount;
      if v_credits is null then v_result := 'amount matches no credit pack, nothing added';
      elsif not exists (select 1 from public.runner_buyer_key where label = v_label) then v_result := 'no key with that label, nothing added';
      else
        perform public.runner_add_credits(v_label, v_credits, 'PayPal credit pack $' || v_amount, v_res);
        v_result := 'added ' || v_credits || ' credits to ' || v_label;
      end if;
    end if;

  elsif v_type in ('PAYMENT.CAPTURE.REFUNDED', 'PAYMENT.CAPTURE.REVERSED') then
    -- Take back what that capture's pack added, as far as the balance allows. A refund links up to its capture;
    -- a reversal is the capture itself.
    v_cap := case when v_type = 'PAYMENT.CAPTURE.REVERSED' then v_res else (
      select regexp_replace(x ->> 'href', '^.*/captures/([A-Z0-9]+).*$', '\1') from jsonb_array_elements(coalesce(r -> 'links', '[]'::jsonb)) x
      where x ->> 'rel' = 'up' and x ->> 'href' ~ '/captures/[A-Z0-9]+' limit 1) end;
    select l.key_id, l.delta into v_key_id, v_credits from public.runner_buyer_credit_log l
      where v_cap is not null and l.external_ref = v_cap and l.delta > 0 order by l.id limit 1;
    if v_key_id is null then v_result := 'no pack found for this capture, nothing taken back';
    elsif exists (select 1 from public.runner_buyer_credit_log where key_id = v_key_id and delta < 0 and reason = 'PayPal refund of ' || v_cap) then
      v_result := 'already taken back';
    else
      select * into v_key from public.runner_buyer_key where id = v_key_id for update;
      v_take := least(v_credits, v_key.credit_balance);
      update public.runner_buyer_key set credit_balance = credit_balance - v_take where id = v_key_id;
      insert into public.runner_buyer_credit_log (key_id, delta, reason, external_ref) values (v_key_id, -v_take, 'PayPal refund of ' || v_cap, v_res);
      v_result := 'took back ' || v_take || ' credits from ' || v_key.label;
    end if;

  else
    v_result := 'ignored';
  end if;

  update public.runner_paypal_event set result = v_result where event_id = v_id;
  return v_result;
end $$;

-- Makes the key for a paid subscription that has none yet, and links them. The key is shown once.
create or replace function public.runner_paypal_issue_key(p_subscription_id text, p_buyer text)
returns table (key text, label text, plan text)
language plpgsql as $$
declare v_sub public.runner_paypal_subscription; v_new record;
begin
  select * into v_sub from public.runner_paypal_subscription where subscription_id = p_subscription_id for update;
  if not found then raise exception 'no subscription %', p_subscription_id; end if;
  if v_sub.key_id is not null then raise exception 'subscription % already has a key', p_subscription_id; end if;
  if v_sub.plan is null then raise exception 'its PayPal plan is not linked yet; add it to runner_paypal_plan'; end if;
  select * into v_new from public.runner_issue_key(p_buyer, public.runner_paypal_key_plan(v_sub.status, v_sub.plan), 0, null, p_subscription_id, 'PayPal subscription');
  update public.runner_paypal_subscription set key_id = v_new.key_id, updated_at = now() where subscription_id = p_subscription_id;
  return query select v_new.key, v_new.label, v_new.plan;
end $$;
