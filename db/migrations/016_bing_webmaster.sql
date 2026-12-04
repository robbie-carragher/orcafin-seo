-- Bing Webmaster Tools data (already applied to Supabase on 2026-12-04 as migration "bing_webmaster_tables").
-- Search performance comes from edge function bing-performance (daily, GitHub Actions "Daily pulls").
-- AI Performance (Copilot citations) has no API: loaded monthly from the BWT interface (job bing_ai).
create table if not exists public.bing_site_daily (
  property_id uuid not null references public.properties(id) on delete cascade,
  date date not null, clicks int not null default 0, impressions int not null default 0,
  fetched_at timestamptz not null default now(), primary key (property_id, date));
create table if not exists public.bing_query_weekly (
  property_id uuid not null references public.properties(id) on delete cascade,
  week_date date not null, query text not null, clicks int not null default 0, impressions int not null default 0,
  avg_click_position numeric, avg_impression_position numeric,
  fetched_at timestamptz not null default now(), primary key (property_id, week_date, query));
create table if not exists public.bing_page_stats (
  property_id uuid not null references public.properties(id) on delete cascade,
  week_date date not null, page text not null, clicks int not null default 0, impressions int not null default 0,
  avg_click_position numeric, avg_impression_position numeric,
  fetched_at timestamptz not null default now(), primary key (property_id, week_date, page));
create table if not exists public.bing_ai_citations_daily (
  property_id uuid not null references public.properties(id) on delete cascade,
  date date not null, citations int not null default 0, avg_cited_pages numeric, source text not null default 'bwt_ui',
  fetched_at timestamptz not null default now(), primary key (property_id, date));
create table if not exists public.bing_ai_grounding_queries (
  property_id uuid not null references public.properties(id) on delete cascade,
  period_start date not null, period_end date not null, query text not null, intent text, topic text,
  citations int, citation_share numeric, fetched_at timestamptz not null default now(),
  primary key (property_id, period_start, period_end, query));
create table if not exists public.bing_ai_cited_pages (
  property_id uuid not null references public.properties(id) on delete cascade,
  period_start date not null, period_end date not null, page text not null, citations int,
  fetched_at timestamptz not null default now(), primary key (property_id, period_start, period_end, page));
alter table public.bing_site_daily enable row level security;
alter table public.bing_query_weekly enable row level security;
alter table public.bing_page_stats enable row level security;
alter table public.bing_ai_citations_daily enable row level security;
alter table public.bing_ai_grounding_queries enable row level security;
alter table public.bing_ai_cited_pages enable row level security;
