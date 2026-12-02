-- Core Web Vitals.
-- cwv_field: real-user data from the Chrome UX Report (CrUX) API, 28-day rolling p75 values,
--   for the whole site (scope 'origin', url '') and for key pages (scope 'url') that have enough traffic.
-- psi_runs: lab tests from the PageSpeed Insights API (Lighthouse), per page, mobile and desktop.
-- Filled by: python -m workers.cwv_ingest   (weekly job 'cwv' on the Schedule page)
-- Adds two tables, one view and job rows. Changes no existing data.

create table if not exists public.cwv_field (
  property_id  uuid not null references public.properties(id) on delete cascade,
  as_of        date not null,               -- last day of CrUX's 28-day collection period
  scope        text not null check (scope in ('origin','url')),
  url          text not null default '',    -- '' for origin rows
  form_factor  text not null check (form_factor in ('ALL','PHONE','DESKTOP')),
  lcp_p75_ms   numeric,
  inp_p75_ms   numeric,
  cls_p75      numeric,
  fcp_p75_ms   numeric,
  ttfb_p75_ms  numeric,
  lcp_good     numeric,                     -- share of page loads rated good (0 to 1)
  inp_good     numeric,
  cls_good     numeric,
  fetched_at   timestamptz not null default now(),
  primary key (property_id, as_of, scope, url, form_factor)
);
create index if not exists cwv_field_prop_idx on public.cwv_field (property_id, as_of desc);
alter table public.cwv_field enable row level security;

create table if not exists public.psi_runs (
  property_id  uuid not null references public.properties(id) on delete cascade,
  run_on       date not null default current_date,
  url          text not null,
  strategy     text not null check (strategy in ('mobile','desktop')),
  performance  numeric,                     -- Lighthouse performance score (0 to 1)
  lcp_ms       numeric,
  cls          numeric,
  tbt_ms       numeric,
  fcp_ms       numeric,
  speed_index_ms numeric,
  error        text,
  fetched_at   timestamptz not null default now(),
  primary key (property_id, run_on, url, strategy)
);
create index if not exists psi_runs_prop_idx on public.psi_runs (property_id, run_on desc);
alter table public.psi_runs enable row level security;

-- Latest CrUX row per site / scope / url / form factor, with Google's pass/fail rating.
-- Thresholds (p75): LCP good <= 2500 ms, poor > 4000; INP good <= 200, poor > 500; CLS good <= 0.1, poor > 0.25.
create or replace view public.v_cwv_latest as
select distinct on (f.property_id, f.scope, f.url, f.form_factor)
  f.*,
  case when f.lcp_p75_ms is null then null when f.lcp_p75_ms <= 2500 then 'good'
       when f.lcp_p75_ms <= 4000 then 'needs-improvement' else 'poor' end as lcp_rating,
  case when f.inp_p75_ms is null then null when f.inp_p75_ms <= 200 then 'good'
       when f.inp_p75_ms <= 500 then 'needs-improvement' else 'poor' end as inp_rating,
  case when f.cls_p75 is null then null when f.cls_p75 <= 0.1 then 'good'
       when f.cls_p75 <= 0.25 then 'needs-improvement' else 'poor' end as cls_rating,
  (f.lcp_p75_ms <= 2500 and f.inp_p75_ms <= 200 and f.cls_p75 <= 0.1) as passes
from public.cwv_field f
order by f.property_id, f.scope, f.url, f.form_factor, f.as_of desc;

-- Weekly Core Web Vitals job for every active site (one row per domain).
insert into public.jobs (property_id, slug, task, lane, cadence, grace, run_source, notes)
select distinct on (p.domain) p.id, 'cwv', 'Core Web Vitals (CrUX + PageSpeed)', 'auto-mac',
  interval '7 days', interval '2 days', 'ingest:cwv', 'workers.cwv_ingest'
from public.properties p
where p.active
order by p.domain, (p.gsc_site_url is not null) desc, p.created_at
on conflict (property_id, slug) do nothing;
