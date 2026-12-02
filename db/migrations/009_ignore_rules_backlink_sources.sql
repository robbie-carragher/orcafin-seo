-- 1. Crawl ignore rules: issues that are correct on purpose (noindexed legal and category
--    pages, blog pagination sharing a meta description). Matching issues are hidden from the
--    issue counts, the fix list and the new/fixed comparison. They stay in crawl_issues.
-- 2. Backlink sources: allow Ubersuggest, SEO SpyGlass and manual entries alongside
--    moz, bing, gsc and ahrefs.
-- Changes no existing rows. Recreates the three crawl views with the same columns.

create table if not exists public.crawl_ignore (
  id          bigint generated always as identity primary key,
  property_id uuid not null references public.properties(id) on delete cascade,
  issue       text not null,               -- issue key from crawl_issues, e.g. non_indexable_200
  path_regex  text not null,               -- matched against the URL path, e.g. ^/category/
  reason      text not null,
  created_at  timestamptz not null default now(),
  unique (property_id, issue, path_regex)
);
alter table public.crawl_ignore enable row level security;

create or replace view public.v_crawl_issues_active as
select i.*
from public.crawl_issues i
where not exists (
  select 1 from public.crawl_ignore g
  where g.property_id = i.property_id and g.issue = i.issue
    and regexp_replace(i.url, '^https?://[^/]+', '') ~ g.path_regex);

create or replace view public.v_crawl_issue_trend as
with ranked as (
  select id, property_id,
    row_number() over (partition by property_id order by started_at desc) as rn
  from public.crawl_runs where status = 'ok'
)
select r.property_id, i.issue, max(i.severity) as severity,
  count(*) filter (where r.rn = 1) as current_count,
  count(*) filter (where r.rn = 2) as previous_count
from ranked r join public.v_crawl_issues_active i on i.run_id = r.id
where r.rn <= 2
group by r.property_id, i.issue;

create or replace view public.v_crawl_issue_changes as
with ranked as (
  select id, property_id,
    row_number() over (partition by property_id order by started_at desc) as rn
  from public.crawl_runs where status = 'ok'
), cur as (
  select i.run_id, i.property_id, i.url, i.issue, i.severity, i.detail
  from public.v_crawl_issues_active i join ranked r on r.id = i.run_id and r.rn = 1
), prev as (
  select i.run_id, i.property_id, i.url, i.issue, i.severity, i.detail
  from public.v_crawl_issues_active i join ranked r on r.id = i.run_id and r.rn = 2
)
select coalesce(c.property_id, p.property_id) as property_id,
  coalesce(c.url, p.url) as url,
  coalesce(c.issue, p.issue) as issue,
  coalesce(c.severity, p.severity) as severity,
  case when p.url is null then 'new' else 'fixed' end as change
from cur c full join prev p using (property_id, url, issue)
where c.url is null or p.url is null;

create or replace view public.v_crawl_priority as
select i.property_id, i.url, i.issue, i.severity, i.detail,
  coalesce(g.impressions, 0::bigint) as impressions_28d,
  coalesce(g.clicks, 0::bigint) as clicks_28d
from public.v_crawl_issues_active i
join public.v_crawl_latest l on l.id = i.run_id
left join (
  select property_id, page, sum(impressions) as impressions, sum(clicks) as clicks
  from public.gsc_page_daily
  where date >= current_date - 31
  group by property_id, page
) g on g.property_id = i.property_id and rtrim(g.page, '/') = rtrim(i.url, '/');

-- Art One: intentional noindex and pagination rules.
insert into public.crawl_ignore (property_id, issue, path_regex, reason)
select p.id, v.issue, v.path_regex, v.reason
from public.properties p
cross join (values
  ('non_indexable_200', '^/category/',                 'Category archives are noindexed on purpose (Rank Math)'),
  ('non_indexable_200', '^/privacy-policy/?$',         'Legal page, noindex on purpose'),
  ('non_indexable_200', '^/cookie-policy',             'Legal page, noindex on purpose'),
  ('non_indexable_200', '^/terms-of-service/?$',       'Legal page, noindex on purpose'),
  ('meta_description_duplicate', '^/blog/(page/[0-9]+/)?$', 'Blog index pagination shares one description')
) as v(issue, path_regex, reason)
where p.domain = 'artonetranslations.com' and p.active
on conflict do nothing;

-- Wider backlink sources.
alter table public.backlink_metrics drop constraint if exists backlink_metrics_provider_check;
alter table public.backlink_metrics add constraint backlink_metrics_provider_check
  check (provider in ('moz','bing','gsc','ahrefs','ubersuggest','spyglass','manual'));
alter table public.backlinks drop constraint if exists backlinks_provider_check;
alter table public.backlinks add constraint backlinks_provider_check
  check (provider in ('moz','bing','gsc','ahrefs','ubersuggest','spyglass','manual'));
alter table public.linking_domains drop constraint if exists linking_domains_provider_check;
alter table public.linking_domains add constraint linking_domains_provider_check
  check (provider in ('moz','bing','gsc','ahrefs','ubersuggest','spyglass','manual'));
