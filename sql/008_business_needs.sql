-- Business needs intake: requests that local businesses send from the public "Tell us what your business needs"
-- page (gh-pages business-needs/index.html) through the `intake` Neon function (intake/index.mjs).
-- Read new requests:   select * from business_needs_inbox;
-- Mark one handled:    update business_need_request set status = 'contacted' where id = <id>;
-- After adding one to the Finister Prospect Tracker sheet:
--                      update business_need_request set status = 'added_to_tracker', tracker_added_at = now() where id = <id>;
-- Finister Global Trust.

create table if not exists business_need_request (
  id             bigint generated always as identity primary key,
  ref            text not null unique,
  received_at    timestamptz not null default now(),
  business_name  text not null check (length(business_name) between 1 and 120),
  contact_name   text not null check (length(contact_name) between 1 and 80),
  phone          text check (phone is null or length(phone) between 7 and 30),
  email          text check (email is null or length(email) between 5 and 160),
  contact_pref   text not null default 'either' check (contact_pref in ('phone', 'text', 'email', 'either')),
  city           text not null check (length(city) between 1 and 80),
  state          text not null check (length(state) between 2 and 40),
  business_type  text not null check (length(business_type) between 1 and 80),
  website        text check (website is null or length(website) <= 200),
  needs          text[] not null check (cardinality(needs) between 1 and 10),
  other_need     text check (other_need is null or length(other_need) <= 300),
  urgency        text not null check (urgency in ('this_week', 'this_month', 'next_3_months', 'just_exploring')),
  notes          text check (notes is null or length(notes) <= 2000),
  consent        boolean not null check (consent),
  consent_text   text not null,
  ip_day_hash    text,
  status         text not null default 'new' check (status in ('new', 'contacted', 'added_to_tracker', 'won', 'lost', 'spam', 'closed')),
  tracker_added_at timestamptz,
  is_test        boolean not null default false,
  check (phone is not null or email is not null)
);
create index if not exists business_need_request_received on business_need_request (received_at desc);
create index if not exists business_need_request_ip_day on business_need_request (ip_day_hash, received_at);

-- Tier matches the Finister Prospect Tracker: Local (Sparks/Reno), State (Nevada), Regional (West), US.
create or replace view business_needs_inbox as
select id, ref, received_at at time zone 'America/Los_Angeles' as received_pt, status,
  business_name, business_type, contact_name, phone, email, contact_pref, city, state, website,
  array_to_string(needs, ', ') as needs, other_need, urgency, notes,
  case
    when upper(state) in ('NV', 'NEVADA') and lower(city) in ('sparks', 'reno') then 'Local'
    when upper(state) in ('NV', 'NEVADA') then 'State'
    when upper(state) in ('CA', 'CALIFORNIA', 'OR', 'OREGON', 'WA', 'WASHINGTON', 'ID', 'IDAHO', 'UT', 'UTAH',
                          'AZ', 'ARIZONA', 'NM', 'NEW MEXICO', 'CO', 'COLORADO', 'WY', 'WYOMING', 'MT', 'MONTANA',
                          'AK', 'ALASKA', 'HI', 'HAWAII') then 'Regional'
    else 'US'
  end as tier,
  tracker_added_at
from business_need_request
where not is_test and status <> 'spam'
order by received_at desc;
