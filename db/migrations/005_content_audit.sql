-- Content audit: one row per page with 12-month search performance, recent trend,
-- keyword overlap with other pages, and the latest crawl's indexing and link data.
-- Replaces the manual article audit (keep, rewrite, merge, retire decisions).
-- Adds one table and one view; changes no existing data.

-- Page totals with no device/country split. Splitting page data by country makes Google
-- drop small rows for privacy (about 70% of page clicks were missing in gsc_page_daily),
-- so page-level reporting reads this table. Filled by: python -m workers.gsc_ingest --backfill-pages
create table if not exists gsc_page_totals_daily (
  property_id  uuid not null references properties(id) on delete cascade,
  date         date not null,
  page         text not null,
  clicks       integer not null,
  impressions  integer not null,
  ctr          numeric not null,
  position     numeric not null,
  fetched_at   timestamptz not null default now(),
  primary key (property_id, date, page)
);
create index if not exists gsc_page_totals_daily_prop_date on gsc_page_totals_daily (property_id, date);
alter table gsc_page_totals_daily enable row level security;

create or replace view v_content_audit as
with ends as (
  select property_id, max(date) as data_end from gsc_site_daily group by property_id
), pg as (
  select g.property_id, g.page,
    sum(g.clicks) as clicks_12m,
    sum(g.impressions) as impressions_12m,
    sum(g.position * g.impressions) / nullif(sum(g.impressions), 0) as position_12m,
    coalesce(sum(g.impressions) filter (where g.date > n.data_end - 90), 0) as impressions_90d,
    coalesce(sum(g.impressions) filter (where g.date <= n.data_end - 90 and g.date > n.data_end - 180), 0) as impressions_prev_90d,
    max(g.date) filter (where g.impressions > 0) as last_seen,
    max(n.data_end) as data_end
  from gsc_page_totals_daily g join ends n using (property_id)
  where g.date > n.data_end - 365 and g.page not like '%#%'
  group by g.property_id, g.page
), qp as (
  -- queries with real impressions on each page (10+ in 12 months)
  select g.property_id, g.page, g.query
  from gsc_query_daily g join ends n using (property_id)
  where g.date > n.data_end - 365 and g.page not like '%#%'
  group by g.property_id, g.page, g.query
  having sum(g.impressions) >= 10
), ov as (
  select a.property_id, a.page,
    count(distinct a.query) as shared_queries,
    count(distinct b.page) as overlapping_pages
  from qp a join qp b on b.property_id = a.property_id and b.query = a.query and b.page <> a.page
  group by a.property_id, a.page
), cp as (
  select l.property_id, c.url, c.status_code, c.indexability, c.indexability_status,
         c.redirect_url, c.unique_inlinks, c.word_count
  from v_crawl_latest l join crawl_pages c on c.run_id = l.id
)
select pg.property_id, pg.page, pg.data_end,
  pg.clicks_12m, pg.impressions_12m, pg.position_12m,
  pg.impressions_90d, pg.impressions_prev_90d, pg.last_seen,
  coalesce(ov.shared_queries, 0) as shared_queries,
  coalesce(ov.overlapping_pages, 0) as overlapping_pages,
  cp.status_code, cp.indexability, cp.indexability_status, cp.redirect_url,
  cp.unique_inlinks, cp.word_count,
  case
    when cp.status_code between 300 and 399 then 'Redirected'
    when cp.status_code >= 400 then 'Error'
    when cp.indexability = 'Non-Indexable' then 'Not indexable'
    when pg.last_seen <= pg.data_end - 30 then 'Dropped'
    when pg.impressions_prev_90d >= 100 and pg.impressions_90d < pg.impressions_prev_90d * 0.5 then 'Decaying'
    when pg.impressions_90d >= 100 and pg.impressions_90d > pg.impressions_prev_90d * 1.25 then 'Growing'
    else 'Stable'
  end as status
from pg
left join ov using (property_id, page)
left join cp on cp.property_id = pg.property_id and cp.url = pg.page
where pg.impressions_12m >= 50;
