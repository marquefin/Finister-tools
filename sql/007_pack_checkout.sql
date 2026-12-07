-- Credit packs on the checkout page. Applied after 005_checkout.sql (006_ship.sql is unrelated). Safe to run again.
-- The runner makes the PayPal order itself (the price comes from runner_paypal_pack, never from the browser), takes
-- the payment itself, then calls runner_paypal_pack_apply once with what PayPal answered. Each PayPal capture is
-- applied once, whether the checkout page or the PayPal notification gets there first:
--   no key label on the order  -> a new key with the pack's credits, shown once on the checkout page
--   a key label on the order   -> the pack's credits are added to that key
-- See sales:  select * from runner_paypal_pack_sale order by created_at desc;

create table if not exists public.runner_paypal_pack_sale (
  capture_id text primary key check (capture_id ~ '^[A-Z0-9]{6,40}$'),
  order_id   text,
  price_usd  numeric(8,2) not null,
  credits    bigint not null,
  label      text,                                            -- the key the buyer asked to top up, if any
  key_id     bigint references public.runner_buyer_key (id),  -- null until the credits are on a key
  buyer      text,
  created_at timestamptz not null default now(),
  applied_at timestamptz
);

-- The packs the checkout page offers, cheapest first.
create or replace function public.runner_paypal_checkout_packs()
returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'price', trim(trailing '.' from trim(trailing '0' from price_usd::text)),
           'credits', credits) order by price_usd), '[]'::jsonb)
  from public.runner_paypal_pack
$$;

-- Whether a key label can be topped up (an active key). Says nothing else about the key.
create or replace function public.runner_paypal_label_ok(p_label text)
returns boolean language sql stable as $$
  select exists (select 1 from public.runner_buyer_key where label = lower(btrim(p_label)) and status = 'active')
$$;

-- p_status, p_amount, p_currency and p_custom_id come from PayPal itself. p_from is 'checkout' or 'webhook'.
-- custom_id is 'finpack:new' or 'finpack:<label>' for orders the checkout made, or a bare label (older pay links).
-- Returns state:
--   'new'        key made now with the credits; key holds it (shown this once)
--   'topped_up'  credits added now to the key with that label
--   'applied'    this capture was already applied; key is null
--   'waiting'    paid for a new key; the key is made when the checkout page asks (notification got there first)
--   'pending'    PayPal hasn't completed the capture yet
--   'not_usd' / 'no_pack' / 'no_label'   nothing added
create or replace function public.runner_paypal_pack_apply(
  p_capture_id text, p_order_id text, p_status text, p_amount numeric, p_currency text,
  p_custom_id text, p_buyer text, p_from text)
returns table (state text, key text, label text, credits bigint)
language plpgsql as $$
declare
  v_sale public.runner_paypal_pack_sale; v_credits bigint; v_label text; v_new record;
  v_custom text := lower(btrim(coalesce(p_custom_id, '')));
begin
  if p_capture_id is null or p_capture_id !~ '^[A-Z0-9]{6,40}$' then raise exception 'not a PayPal capture id'; end if;
  if upper(coalesce(p_status, '')) <> 'COMPLETED' then return query select 'pending'::text, null::text, null::text, null::bigint; return; end if;
  if p_currency is distinct from 'USD' then return query select 'not_usd'::text, null::text, null::text, null::bigint; return; end if;
  select p.credits into v_credits from public.runner_paypal_pack p where p.price_usd = p_amount;
  if v_credits is null then return query select 'no_pack'::text, null::text, null::text, null::bigint; return; end if;
  if v_custom ~ '^finpack:[0-9a-f]{8}$' then v_label := substr(v_custom, 9);
  elsif v_custom ~ '^[0-9a-f]{8}$' then v_label := v_custom;
  elsif v_custom <> 'finpack:new' then return query select 'no_label'::text, null::text, null::text, null::bigint; return;
  end if;

  -- One row per capture. A second caller waits here for the first to finish, then sees its row.
  insert into public.runner_paypal_pack_sale (capture_id, order_id, price_usd, credits, label, buyer)
  values (p_capture_id, nullif(btrim(p_order_id), ''), p_amount, v_credits, v_label, nullif(left(btrim(coalesce(p_buyer, '')), 200), ''))
  on conflict (capture_id) do nothing;
  select * into v_sale from public.runner_paypal_pack_sale s where s.capture_id = p_capture_id for update;
  if v_sale.key_id is not null then
    return query select 'applied'::text, null::text, k.label, v_sale.credits from public.runner_buyer_key k where k.id = v_sale.key_id;
    return;
  end if;
  if v_sale.order_id is null and nullif(btrim(p_order_id), '') is not null then
    update public.runner_paypal_pack_sale s set order_id = btrim(p_order_id) where s.capture_id = p_capture_id;
  end if;

  -- A top-up: the key must still be there and active. Otherwise the buyer gets a new key instead.
  if v_sale.label is not null and public.runner_paypal_label_ok(v_sale.label) then
    perform public.runner_add_credits(v_sale.label, v_sale.credits, 'PayPal credit pack $' || v_sale.price_usd, p_capture_id);
    update public.runner_paypal_pack_sale s set key_id = (select k.id from public.runner_buyer_key k where k.label = v_sale.label),
      applied_at = now() where s.capture_id = p_capture_id;
    return query select 'topped_up'::text, null::text, v_sale.label, v_sale.credits;
    return;
  end if;

  -- A new key can only be handed over on the checkout page, so a notification just records the sale.
  if p_from <> 'checkout' then return query select 'waiting'::text, null::text, v_sale.label, v_sale.credits; return; end if;
  select * into v_new from public.runner_issue_key(coalesce(v_sale.buyer, nullif(btrim(p_buyer), ''), 'PayPal credit pack buyer'),
    'credits', 0, null, p_capture_id, 'PayPal credit pack, checkout page');
  perform public.runner_add_credits(v_new.label, v_sale.credits, 'PayPal credit pack $' || v_sale.price_usd, p_capture_id);
  update public.runner_paypal_pack_sale s set key_id = v_new.key_id, applied_at = now() where s.capture_id = p_capture_id;
  return query select 'new'::text, v_new.key, v_new.label, v_sale.credits;
end $$;

-- The PayPal notification for a capture now goes through runner_paypal_pack_apply too, so a capture the checkout
-- page already applied isn't counted twice. Only that branch of runner_paypal_apply changes.
create or replace function public.runner_paypal_capture_note(r jsonb, v_res text)
returns text language plpgsql as $$
declare v_row record;
begin
  select * into v_row from public.runner_paypal_pack_apply(v_res, r #>> '{supplementary_data,related_ids,order_id}', 'COMPLETED',
    nullif(r #>> '{amount,value}', '')::numeric, r #>> '{amount,currency_code}', r ->> 'custom_id', null, 'webhook');
  return case v_row.state
    when 'topped_up' then 'added ' || v_row.credits || ' credits to ' || v_row.label
    when 'applied' then 'already applied'
    when 'waiting' then case when v_row.label is null then 'pack paid, key is made on the checkout page'
                        else 'pack paid for key ' || v_row.label || ', which is not active; nothing added yet' end
    when 'not_usd' then 'not USD, nothing added'
    when 'no_pack' then 'amount matches no credit pack, nothing added'
    when 'no_label' then 'no key label on the payment, nothing added'
    else v_row.state end;
end $$;
