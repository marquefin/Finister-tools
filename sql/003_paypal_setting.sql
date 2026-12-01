-- Where the runner reads the PayPal app's settings, so they can be set in the Neon SQL Editor
-- (branch br-sweet-glade-bdk1d7x0) instead of a redeploy. Applied after 002_paypal.sql. Safe to run again.
-- The function's PAYPAL_* environment variables, if set, win over this row. Changes take effect within a minute.
--
--   insert into runner_paypal_setting (client_id, client_secret, webhook_id)
--   values ('<Client ID>', '<Secret>', '<Webhook ID>')
--   on conflict (id) do update set client_id = excluded.client_id, client_secret = excluded.client_secret,
--     webhook_id = excluded.webhook_id, updated_at = now();
--
-- env is 'live' by default; set it to 'sandbox' to test with PayPal's sandbox app instead.

create table if not exists public.runner_paypal_setting (
  id            int primary key default 1 check (id = 1),
  client_id     text not null check (length(btrim(client_id)) between 10 and 200),
  client_secret text not null check (length(btrim(client_secret)) between 10 and 200),
  webhook_id    text not null check (length(btrim(webhook_id)) between 5 and 100),
  env           text not null default 'live' check (env in ('live', 'sandbox')),
  updated_at    timestamptz not null default now()
);
