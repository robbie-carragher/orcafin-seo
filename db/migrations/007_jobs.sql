-- Jobs: every recurring task per site, with how it runs and how often.
-- v_job_status reads the last run from the existing run logs where one exists
-- (ingest_runs, crawl_runs, linking_domains/backlink_metrics, manual_metrics)
-- and from job_runs for assisted and manual tasks that have no log of their own.
-- Adds two tables and one view, seeds Art One's jobs. Changes no existing data.

create table if not exists public.jobs (
  id          bigint generated always as identity primary key,
  property_id uuid not null references public.properties(id) on delete cascade,
  slug        text not null,
  task        text not null,
  lane        text not null check (lane in ('auto-cloud','auto-mac','assisted','manual')),
  cadence     interval not null,
  grace       interval not null default interval '1 day',
  owner       text not null default 'Robbie',
  -- where the last run is read from:
  --   ingest:<source>  ingest_runs.source      crawl     crawl_runs
  --   backlinks        linking_domains / backlink_metrics for the site's link target
  --   manual_metric:<source>  manual_metrics.source      log  job_runs
  run_source  text not null default 'log',
  notes       text,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (property_id, slug)
);
alter table public.jobs enable row level security;

-- Completion log for jobs that have no automatic run log.
create table if not exists public.job_runs (
  id       bigint generated always as identity primary key,
  job_id   bigint not null references public.jobs(id) on delete cascade,
  ran_at   timestamptz not null default now(),
  status   text not null default 'ok' check (status in ('ok','error','skipped')),
  note     text
);
create index if not exists job_runs_job_idx on public.job_runs (job_id, ran_at desc);
alter table public.job_runs enable row level security;

create or replace view public.v_job_status as
with last_run as (
  select j.id as job_id,
    coalesce(
      case when j.run_source like 'ingest:%' then (
        select r.finished_at from public.ingest_runs r
        where r.property_id = j.property_id and r.source = split_part(j.run_source, ':', 2)
        order by r.started_at desc limit 1) end,
      case when j.run_source = 'crawl' then (
        select r.finished_at from public.crawl_runs r
        where r.property_id = j.property_id order by r.started_at desc limit 1) end,
      case when j.run_source = 'backlinks' then (
        select greatest(
          (select max(d.last_fetched) from public.linking_domains d where d.target_id = t.id),
          (select max(m.fetched_at) from public.backlink_metrics m where m.target_id = t.id))
        from public.link_targets t
        where t.property_id = j.property_id and not t.is_competitor limit 1) end,
      case when j.run_source like 'manual_metric:%' then (
        select max(m.as_of)::timestamptz from public.manual_metrics m
        where m.property_id = j.property_id and m.source = split_part(j.run_source, ':', 2)) end,
      (select max(x.ran_at) from public.job_runs x where x.job_id = j.id)
    ) as last_run_at,
    coalesce(
      case when j.run_source like 'ingest:%' then (
        select r.status from public.ingest_runs r
        where r.property_id = j.property_id and r.source = split_part(j.run_source, ':', 2)
        order by r.started_at desc limit 1) end,
      case when j.run_source = 'crawl' then (
        select r.status from public.crawl_runs r
        where r.property_id = j.property_id order by r.started_at desc limit 1) end,
      (select x.status from public.job_runs x where x.job_id = j.id order by x.ran_at desc limit 1)
    ) as last_status,
    coalesce(
      case when j.run_source like 'ingest:%' then (
        select r.error from public.ingest_runs r
        where r.property_id = j.property_id and r.source = split_part(j.run_source, ':', 2)
        order by r.started_at desc limit 1) end,
      case when j.run_source = 'crawl' then (
        select r.error from public.crawl_runs r
        where r.property_id = j.property_id order by r.started_at desc limit 1) end,
      (select x.note from public.job_runs x where x.job_id = j.id order by x.ran_at desc limit 1)
    ) as last_note
  from public.jobs j
)
select j.id, j.property_id, p.domain, c.name as client,
  j.slug, j.task, j.lane, j.cadence, j.owner, j.run_source, j.notes,
  l.last_run_at,
  coalesce(l.last_status, case when l.last_run_at is not null then 'ok' end) as last_status,
  l.last_note,
  l.last_run_at + j.cadence as next_due,
  case
    when l.last_run_at is null then 'never'
    when l.last_status = 'error' then 'failed'
    when now() > l.last_run_at + j.cadence + j.grace then 'overdue'
    when now() > l.last_run_at + j.cadence then 'due'
    else 'ok'
  end as state
from public.jobs j
join last_run l on l.job_id = j.id
join public.properties p on p.id = j.property_id
left join public.clients c on c.id = p.client_id
where j.active;

-- Seed Art One's recurring jobs (looked up by domain, no hardcoded ids).
insert into public.jobs (property_id, slug, task, lane, cadence, grace, run_source, notes)
select p.id, v.slug, v.task, v.lane, v.cadence::interval, v.grace::interval, v.run_source, v.notes
from public.properties p
cross join (values
  ('gsc_daily',      'Search Console daily pull',      'auto-mac', '1 day',   '1 day',   'ingest:gsc',            'workers.gsc_ingest, 5:15 AM'),
  ('ga4_daily',      'GA4 daily pull',                 'auto-mac', '1 day',   '1 day',   'ingest:ga4',            'workers.ga4_ingest, 5:15 AM'),
  ('sf_crawl',       'Screaming Frog crawl',           'auto-mac', '7 days',  '2 days',  'crawl',                 'workers.sf_crawl'),
  ('backlinks',      'Backlink check (new referring domains, spam watch)', 'assisted', '1 month', '5 days', 'backlinks', 'Monitor only. No disavow without credible risk.'),
  ('spyglass',       'SEO SpyGlass totals',            'manual',   '1 month', '5 days',  'manual_metric:spyglass', 'Free edition: enter totals in manual_metrics'),
  ('manual_actions', 'Search Console Manual Actions check', 'manual', '1 month', '5 days', 'log',              'Search Console > Security & Manual Actions'),
  ('month_end',      'Month-end report and client email', 'assisted', '1 month', '5 days', 'log',              'monthly-seo-cycle skill; Olena approves content decisions')
) as v(slug, task, lane, cadence, grace, run_source, notes)
where p.domain = 'artonetranslations.com' and p.active
on conflict (property_id, slug) do nothing;
