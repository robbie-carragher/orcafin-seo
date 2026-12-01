-- Screaming Frog crawl storage: one run per crawl, page snapshot, derived issues.

create table if not exists crawl_runs (
  id           bigserial primary key,
  property_id  uuid not null references properties(id) on delete cascade,
  start_url    text not null,
  sf_version   text,
  status       text not null default 'running',   -- running / ok / error
  urls         integer not null default 0,
  issues       integer not null default 0,
  error        text,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz
);

create table if not exists crawl_pages (
  run_id             bigint not null references crawl_runs(id) on delete cascade,
  url                text not null,
  content_type       text,
  status_code        integer,
  indexability       text,
  indexability_status text,
  title              text,
  title_length       integer,
  meta_description   text,
  meta_description_length integer,
  h1                 text,
  h1_count           integer,
  canonical          text,
  meta_robots        text,
  word_count         integer,
  crawl_depth        integer,
  unique_inlinks     integer,
  response_time      numeric,
  redirect_url       text,
  primary key (run_id, url)
);

create table if not exists crawl_issues (
  run_id       bigint not null references crawl_runs(id) on delete cascade,
  property_id  uuid not null references properties(id) on delete cascade,
  url          text not null,
  issue        text not null,        -- stable code, e.g. title_missing
  severity     text not null,        -- high / medium / low
  detail       text,
  primary key (run_id, url, issue)
);

create index if not exists crawl_issues_prop on crawl_issues (property_id, run_id);
create index if not exists crawl_runs_prop on crawl_runs (property_id, started_at desc);

-- Latest successful crawl per property.
create or replace view v_crawl_latest as
select distinct on (property_id) *
from crawl_runs
where status = 'ok'
order by property_id, started_at desc;

-- Issue counts in the latest crawl vs the one before it.
create or replace view v_crawl_issue_trend as
with ranked as (
  select id, property_id, row_number() over (partition by property_id order by started_at desc) rn
  from crawl_runs where status = 'ok'
)
select r.property_id, i.issue, max(i.severity) as severity,
       count(*) filter (where r.rn = 1) as current_count,
       count(*) filter (where r.rn = 2) as previous_count
from ranked r join crawl_issues i on i.run_id = r.id
where r.rn <= 2
group by r.property_id, i.issue;

-- New and fixed issues between the last two crawls.
create or replace view v_crawl_issue_changes as
with ranked as (
  select id, property_id, row_number() over (partition by property_id order by started_at desc) rn
  from crawl_runs where status = 'ok'
), cur as (
  select i.* from crawl_issues i join ranked r on r.id = i.run_id and r.rn = 1
), prev as (
  select i.* from crawl_issues i join ranked r on r.id = i.run_id and r.rn = 2
)
select coalesce(c.property_id, p.property_id) as property_id,
       coalesce(c.url, p.url)                 as url,
       coalesce(c.issue, p.issue)             as issue,
       coalesce(c.severity, p.severity)       as severity,
       case when p.url is null then 'new' else 'fixed' end as change
from cur c full join prev p using (property_id, url, issue)
where c.url is null or p.url is null;

-- Issues on pages that actually get search impressions, ranked by impressions (last 28 days).
create or replace view v_crawl_priority as
select i.property_id, i.url, i.issue, i.severity, i.detail,
       coalesce(g.impressions, 0) as impressions_28d,
       coalesce(g.clicks, 0)      as clicks_28d
from crawl_issues i
join v_crawl_latest l on l.id = i.run_id
left join (
  select property_id, page, sum(impressions) impressions, sum(clicks) clicks
  from gsc_page_daily where date >= current_date - 31
  group by property_id, page
) g on g.property_id = i.property_id
   and rtrim(g.page, '/') = rtrim(i.url, '/');

alter table crawl_runs   enable row level security;
alter table crawl_pages  enable row level security;
alter table crawl_issues enable row level security;
