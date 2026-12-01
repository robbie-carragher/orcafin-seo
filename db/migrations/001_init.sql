-- Orcafin SEO: initial schema
-- Phase 1: clients, properties, Google credentials, GSC + GA4 storage, raw archive, run log.

create extension if not exists pgcrypto;

-- Clients and their web properties ------------------------------------------

create table if not exists clients (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  slug        text not null unique,
  goals       jsonb not null default '[]'::jsonb,
  contacts    jsonb not null default '[]'::jsonb,
  notes       text,
  created_at  timestamptz not null default now()
);

create table if not exists properties (
  id                      uuid primary key default gen_random_uuid(),
  client_id               uuid references clients(id) on delete set null,
  domain                  text not null,
  gsc_site_url            text unique,             -- 'sc-domain:example.com' or 'https://www.example.com/'
  gsc_permission          text,                    -- siteOwner, siteFullUser, siteRestrictedUser
  ga4_property_id         text,                    -- numeric id, e.g. '123456789'
  active                  boolean not null default true,
  gsc_backfilled_through  date,                    -- last day stored; worker resumes from here
  created_at              timestamptz not null default now()
);

-- Google OAuth (refresh token encrypted app-side with Fernet) ---------------

create table if not exists google_credentials (
  id                       uuid primary key default gen_random_uuid(),
  account_email            text not null unique,
  refresh_token_encrypted  text not null,
  scopes                   text[] not null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

-- Search Console -------------------------------------------------------------
-- Three grains on purpose. Query-level rows drop anonymized queries, and page-level
-- aggregation differs from property-level, so site totals must come from gsc_site_daily.

create table if not exists gsc_site_daily (
  property_id  uuid not null references properties(id) on delete cascade,
  date         date not null,
  device       text not null,
  country      text not null,
  clicks       integer not null,
  impressions  integer not null,
  ctr          numeric not null,
  position     numeric not null,
  fetched_at   timestamptz not null default now(),
  primary key (property_id, date, device, country)
);

create table if not exists gsc_page_daily (
  property_id  uuid not null references properties(id) on delete cascade,
  date         date not null,
  page         text not null,
  device       text not null,
  country      text not null,
  clicks       integer not null,
  impressions  integer not null,
  ctr          numeric not null,
  position     numeric not null,
  fetched_at   timestamptz not null default now(),
  primary key (property_id, date, page, device, country)
);

create table if not exists gsc_query_daily (
  property_id  uuid not null references properties(id) on delete cascade,
  date         date not null,
  query        text not null,
  page         text not null,
  device       text not null,
  clicks       integer not null,
  impressions  integer not null,
  ctr          numeric not null,
  position     numeric not null,
  fetched_at   timestamptz not null default now(),
  primary key (property_id, date, query, page, device)
);

create index if not exists gsc_query_daily_prop_date on gsc_query_daily (property_id, date);
create index if not exists gsc_page_daily_prop_date  on gsc_page_daily  (property_id, date);

-- GSC Generative AI report (UI export only; CSV importer comes later) -------

create table if not exists gsc_genai_import (
  property_id  uuid not null references properties(id) on delete cascade,
  date         date not null,
  page         text not null,
  surface      text not null,          -- ai_overviews / ai_mode / discover, as exported
  impressions  integer not null,
  imported_at  timestamptz not null default now(),
  primary key (property_id, date, page, surface)
);

-- GA4 (worker comes in step 4) ----------------------------------------------

create table if not exists ga4_daily (
  property_id       uuid not null references properties(id) on delete cascade,
  date              date not null,
  landing_page      text not null,
  channel           text not null,
  sessions          integer not null,
  engaged_sessions  integer not null,
  conversions       numeric not null,
  fetched_at        timestamptz not null default now(),
  primary key (property_id, date, landing_page, channel)
);

-- Raw API archive (paid APIs: Ahrefs, DataForSEO) and run log ----------------

create table if not exists api_raw (
  id          bigserial primary key,
  source      text not null,
  endpoint    text not null,
  params      jsonb not null default '{}'::jsonb,
  response    jsonb not null,
  property_id uuid references properties(id) on delete cascade,
  fetched_at  timestamptz not null default now()
);

create table if not exists ingest_runs (
  id           bigserial primary key,
  source       text not null,
  property_id  uuid references properties(id) on delete cascade,
  status       text not null,          -- ok / error
  rows         integer not null default 0,
  days         integer not null default 0,
  error        text,
  started_at   timestamptz not null,
  finished_at  timestamptz not null default now()
);

-- Opportunity views (last 28 days of finalized data) -------------------------

-- Striking distance: average position 4 to 20 with real impressions.
create or replace view v_striking_distance as
select
  q.property_id, q.query, q.page,
  sum(q.clicks)       as clicks,
  sum(q.impressions)  as impressions,
  round(sum(q.clicks)::numeric / nullif(sum(q.impressions), 0), 4)                  as ctr,
  round(sum(q.position * q.impressions) / nullif(sum(q.impressions), 0), 1)         as avg_position
from gsc_query_daily q
where q.date >= current_date - 31
group by q.property_id, q.query, q.page
having sum(q.impressions) >= 50
   and sum(q.position * q.impressions) / nullif(sum(q.impressions), 0) between 4 and 20;

-- Low CTR pages: top-10 average position but CTR under 2%.
create or replace view v_low_ctr_pages as
select
  p.property_id, p.page,
  sum(p.clicks)       as clicks,
  sum(p.impressions)  as impressions,
  round(sum(p.clicks)::numeric / nullif(sum(p.impressions), 0), 4)                  as ctr,
  round(sum(p.position * p.impressions) / nullif(sum(p.impressions), 0), 1)         as avg_position
from gsc_page_daily p
where p.date >= current_date - 31
group by p.property_id, p.page
having sum(p.impressions) >= 200
   and sum(p.position * p.impressions) / nullif(sum(p.impressions), 0) <= 10
   and sum(p.clicks)::numeric / nullif(sum(p.impressions), 0) < 0.02;

-- Cannibalization: one query, two or more pages each taking 10%+ of impressions.
create or replace view v_cannibalization as
with qp as (
  select property_id, query, page, sum(impressions) as impressions, sum(clicks) as clicks
  from gsc_query_daily
  where date >= current_date - 31
  group by property_id, query, page
), shares as (
  select *, impressions::numeric / nullif(sum(impressions) over (partition by property_id, query), 0) as share
  from qp
)
select property_id, query,
       count(*)                                   as competing_pages,
       sum(impressions)                           as impressions,
       array_agg(page order by impressions desc)  as pages
from shares
where share >= 0.10
group by property_id, query
having count(*) >= 2 and sum(impressions) >= 100;

-- Row level security on everywhere. The worker connects as the database owner and
-- bypasses it; client-portal policies are added in the dashboard phase.

alter table clients            enable row level security;
alter table properties         enable row level security;
alter table google_credentials enable row level security;
alter table gsc_site_daily     enable row level security;
alter table gsc_page_daily     enable row level security;
alter table gsc_query_daily    enable row level security;
alter table gsc_genai_import   enable row level security;
alter table ga4_daily          enable row level security;
alter table api_raw            enable row level security;
alter table ingest_runs        enable row level security;
