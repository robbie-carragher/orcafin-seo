-- Fixed due days: a job can be due on a set day of every month (31 = the last day of the month),
-- instead of a set time after its last run. Work on it opens `lead` days before (state 'due',
-- which creates the ClickUp task); a run inside that window counts for that month. Outside the
-- window the job reads 'upcoming'. A job never done counts from the day it was created.
-- Recreates v_job_status with the same columns plus due_day at the end. Changes no existing rows
-- except Art One's month-end job (due the last day of each month).
alter table public.jobs add column if not exists due_day smallint check (due_day between 1 and 31);
alter table public.jobs add column if not exists lead interval not null default interval '7 days';

-- The first due date strictly after `base`, on day `dd` (clamped to the month's last day).
create or replace function public.next_due_day(base date, dd int) returns date
language sql immutable as $$
  with m as (select date_trunc('month', base)::date as m0)
  select case when d1 > base then d1 else d2 end
  from m,
  lateral (select make_date(extract(year from m0)::int, extract(month from m0)::int,
             least(dd, extract(day from (m0 + interval '1 month - 1 day'))::int)) as d1) a,
  lateral (select (m0 + interval '1 month')::date as m1) b,
  lateral (select make_date(extract(year from m1)::int, extract(month from m1)::int,
             least(dd, extract(day from (m1 + interval '1 month - 1 day'))::int)) as d2) c
$$;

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
, timed as (
  select j.*, l.last_run_at, l.last_status, l.last_note,
    case when j.due_day is null then l.last_run_at + j.cadence
         else public.next_due_day(
                coalesce(((l.last_run_at at time zone 'America/Vancouver') + j.lead)::date,
                         (j.created_at at time zone 'America/Vancouver')::date - 1),
                j.due_day::int)::timestamp at time zone 'America/Vancouver'
    end as next_due
  from public.jobs j join last_run l on l.job_id = j.id
)
select t.id, t.property_id, p.domain, c.name as client,
  t.slug, t.task, t.lane, t.cadence, t.owner, t.run_source, t.notes,
  t.last_run_at,
  coalesce(t.last_status, case when t.last_run_at is not null then 'ok' end) as last_status,
  t.last_note,
  t.next_due,
  case
    when t.last_status = 'error' then 'failed'
    when t.due_day is not null then
      case when now() > t.next_due + t.grace + interval '1 day' then 'overdue'
           when now() >= t.next_due - t.lead then 'due'
           else 'upcoming' end
    when t.last_run_at is null then 'never'
    when now() > t.last_run_at + t.cadence + t.grace then 'overdue'
    when now() > t.last_run_at + t.cadence then 'due'
    else 'ok'
  end as state,
  t.due_day
from timed t
join public.properties p on p.id = t.property_id
left join public.clients c on c.id = p.client_id
where t.active;

-- Art One reports on the last day of each month.
update public.jobs j set due_day = 31, task = 'Monthly report and client email (end of month)'
from public.properties p
where p.id = j.property_id and p.domain = 'artonetranslations.com' and j.slug = 'month_end';
