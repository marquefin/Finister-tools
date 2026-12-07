-- Checkout: a buyer subscribes on the runner's /checkout page and gets their key there. Applied after 002_paypal.sql.
-- Safe to run again. The runner asks PayPal for the subscription's real status and plan first (it never trusts the
-- browser), then calls runner_paypal_claim once. A key is made only for an ACTIVE subscription on a linked plan,
-- and only once: a second claim for the same subscription gets no key.

-- The plans the checkout page offers: every PayPal plan linked in runner_paypal_plan, cheapest first.
create or replace function public.runner_paypal_checkout_plans()
returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'plan', r.plan,
           'name', initcap(r.plan),
           'price', trim(trailing '.' from trim(trailing '0' from r.price_usd_month::text)),
           'monthly_credits', r.monthly_credits,
           'paypal_plan_id', p.paypal_plan_id) order by r.price_usd_month, r.plan), '[]'::jsonb)
  from public.runner_paypal_plan p join public.runner_plan r on r.plan = p.plan
  where r.price_usd_month > 0
$$;

-- p_status and p_paypal_plan_id come from PayPal itself. Returns state:
--   'new'          key made now; key holds it (shown this once)
--   'issued'       this subscription already has a key; key is null
--   'pending'      PayPal hasn't made the subscription ACTIVE yet
--   'unknown_plan' its PayPal plan isn't linked in runner_paypal_plan
create or replace function public.runner_paypal_claim(p_subscription_id text, p_paypal_plan_id text, p_status text, p_buyer text)
returns table (state text, key text, label text, plan text)
language plpgsql as $$
declare v_sub public.runner_paypal_subscription; v_plan text; v_new record; v_status text := upper(coalesce(p_status, ''));
begin
  if p_subscription_id is null or p_subscription_id !~ '^I-[A-Z0-9]{6,40}$' then raise exception 'not a PayPal subscription id'; end if;
  select r.plan into v_plan from public.runner_paypal_plan r where r.paypal_plan_id = p_paypal_plan_id;
  -- The upsert locks the row, so two claims at once take turns and only the first makes a key.
  insert into public.runner_paypal_subscription (subscription_id, paypal_plan_id, plan, status)
  values (p_subscription_id, coalesce(p_paypal_plan_id, ''), v_plan, v_status)
  on conflict (subscription_id) do update set
    paypal_plan_id = coalesce(nullif(excluded.paypal_plan_id, ''), runner_paypal_subscription.paypal_plan_id),
    plan = coalesce(excluded.plan, runner_paypal_subscription.plan),
    status = excluded.status, updated_at = now()
  returning * into v_sub;
  if v_sub.plan is null then return query select 'unknown_plan'::text, null::text, null::text, null::text; return; end if;
  if v_sub.key_id is not null then
    update public.runner_buyer_key k set plan = public.runner_paypal_key_plan(v_sub.status, v_sub.plan) where k.id = v_sub.key_id;
    return query select 'issued'::text, null::text, k.label, v_sub.plan from public.runner_buyer_key k where k.id = v_sub.key_id;
    return;
  end if;
  if v_sub.status <> 'ACTIVE' then return query select 'pending'::text, null::text, null::text, v_sub.plan; return; end if;
  select * into v_new from public.runner_issue_key(coalesce(nullif(btrim(p_buyer), ''), 'PayPal subscriber'), v_sub.plan, 0, null, p_subscription_id, 'PayPal subscription, checkout page');
  update public.runner_paypal_subscription set key_id = v_new.key_id, updated_at = now() where subscription_id = p_subscription_id;
  return query select 'new'::text, v_new.key, v_new.label, v_new.plan;
end $$;
