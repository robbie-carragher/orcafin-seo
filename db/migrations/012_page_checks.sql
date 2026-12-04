-- Daily page checker: a short list of important pages per site, fetched every day from the cloud.
-- Records each page's key SEO fields and flags what changed since the previous check.
-- Filled by: python -m workers.page_check   (daily, GitHub Actions)
-- Adds three tables, one view and job rows. Changes no existing data.

-- Pages to check. The worker also adds the home page, service pages and top search pages
-- automatically (source 'auto'); rows added by hand (source 'manual') are always kept.
create table if not exists public.page_watch (
  property_id uuid not null references public.properties(id) on delete cascade,
  url         text not null,
  source      text not null default 'manual' check (source in ('manual','auto')),
  active      boolean not null default true,
  added_at    timestamptz not null default now(),
  primary key (property_id, url)
);
alter table public.page_watch enable row level security;

-- One row per page per day.
create table if not exists public.page_checks (
  property_id      uuid not null references public.properties(id) on delete cascade,
  url              text not null,
  checked_on       date not null default current_date,
  checked_at       timestamptz not null default now(),
  status_code      integer,
  final_url        text,
  redirects        jsonb,          -- [{"url":…, "status":301}, …] hops before the final page
  title            text,
  meta_description text,
  h1               text,           -- first H1
  h1_count         integer,
  canonical        text,
  robots           text,           -- meta robots + X-Robots-Tag, lowercased
  word_count       integer,
  content_hash     text,           -- hash of the visible text
  response_ms      integer,
  error            text,
  primary key (property_id, url, checked_on)
);
create index if not exists page_checks_prop_idx on public.page_checks (property_id, checked_on desc);
alter table public.page_checks enable row level security;

-- Changes between a page's previous check and this one.
create table if not exists public.page_changes (
  id          bigint generated always as identity primary key,
  property_id uuid not null references public.properties(id) on delete cascade,
  url         text not null,
  field       text not null,
  old_value   text,
  new_value   text,
  severity    text not null check (severity in ('high','medium','low')),
  detected_on date not null default current_date,
  detected_at timestamptz not null default now()
);
create index if not exists page_changes_prop_idx on public.page_changes (property_id, detected_at desc);
alter table public.page_changes enable row level security;

create or replace view public.v_page_check_latest as
select distinct on (property_id, url) *
from public.page_checks
order by property_id, url, checked_on desc;

insert into public.jobs (property_id, slug, task, lane, cadence, grace, run_source, notes)
select distinct on (p.domain) p.id, 'page_check', 'Daily page checker (key pages)', 'auto-cloud',
  interval '1 day', interval '1 day', 'ingest:pagecheck', 'GitHub Actions "Daily pulls", 5:15 AM Pacific'
from public.properties p
where p.active
order by p.domain, (p.gsc_site_url is not null) desc, p.created_at
on conflict (property_id, slug) do nothing;
