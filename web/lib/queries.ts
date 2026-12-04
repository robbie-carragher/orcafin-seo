import { q } from "./db";

export type Range = "28d" | "90d" | "16m";
export const RANGE_DAYS: Record<Range, number> = { "28d": 28, "90d": 90, "16m": 480 };

export type Totals = { clicks: number; impressions: number; ctr: number | null; position: number | null };
export type Kpis = { end: string | null; cur: Totals; prev: Totals };

const EMPTY: Totals = { clicks: 0, impressions: 0, ctr: null, position: null };

export async function listSites(clientId: string | null = null) {
  return q<{
    id: string; domain: string; client: string | null; gsc_site_url: string | null;
    ga4_property_id: string | null; end: string | null;
    clicks: number | null; impressions: number | null; prev_clicks: number | null; prev_impressions: number | null;
    high_issues: number | null; last_crawl: string | null;
  }>(`
    with ends as (
      select property_id, max(date) as end from gsc_site_daily group by property_id
    ), tot as (
      select s.property_id,
        sum(s.clicks) filter (where s.date > e.end - 28)                        as clicks,
        sum(s.impressions) filter (where s.date > e.end - 28)                   as impressions,
        sum(s.clicks) filter (where s.date <= e.end - 28 and s.date > e.end - 56)      as prev_clicks,
        sum(s.impressions) filter (where s.date <= e.end - 28 and s.date > e.end - 56) as prev_impressions
      from gsc_site_daily s join ends e using (property_id)
      where s.date > e.end - 56
      group by s.property_id
    ), crawl as (
      select l.property_id, l.finished_at::date::text as last_crawl,
             (select count(*) from crawl_issues i where i.run_id = l.id and i.severity = 'high') as high_issues
      from v_crawl_latest l
    )
    select distinct on (p.domain)
      p.id, p.domain, c.name as client, p.gsc_site_url, p.ga4_property_id, e.end::text as end,
      t.clicks, t.impressions, t.prev_clicks, t.prev_impressions, cr.high_issues, cr.last_crawl
    from properties p
    left join clients c on c.id = p.client_id
    left join ends e on e.property_id = p.id
    left join tot t on t.property_id = p.id
    left join crawl cr on cr.property_id = p.id
    where p.active and ($1::uuid is null or p.client_id = $1::uuid)
    order by p.domain, (p.gsc_site_url is not null) desc, c.name
  `, [clientId]);
}

export async function getSite(id: string) {
  const rows = await q<{
    id: string; domain: string; client: string | null; client_id: string | null; gsc_site_url: string | null;
    ga4_property_id: string | null; gsc_end: string | null; ga4_end: string | null;
  }>(`
    select p.id, p.domain, c.name as client, p.client_id, p.gsc_site_url, p.ga4_property_id,
      (select max(date)::text from gsc_site_daily where property_id = p.id) as gsc_end,
      (select max(date)::text from ga4_daily where property_id = p.id) as ga4_end
    from properties p left join clients c on c.id = p.client_id
    where p.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function gscKpis(id: string, end: string | null): Promise<Kpis> {
  if (!end) return { end, cur: EMPTY, prev: EMPTY };
  const rows = await q<{ period: string; clicks: number; impressions: number; position: number | null }>(`
    select case when date > $2::date - 28 then 'cur' else 'prev' end as period,
      sum(clicks) as clicks, sum(impressions) as impressions,
      sum(position * impressions) / nullif(sum(impressions), 0) as position
    from gsc_site_daily
    where property_id = $1 and date > $2::date - 56 and date <= $2::date
    group by 1`, [id, end]);
  const pick = (p: string): Totals => {
    const r = rows.find((x) => x.period === p);
    return r
      ? { clicks: r.clicks, impressions: r.impressions, ctr: r.impressions ? r.clicks / r.impressions : null, position: r.position }
      : EMPTY;
  };
  return { end, cur: pick("cur"), prev: pick("prev") };
}

export async function gscSeries(id: string, end: string | null, range: Range) {
  if (!end) return [];
  const weekly = range === "16m";
  return q<{ x: string; clicks: number; impressions: number }>(`
    select ${weekly ? "date_trunc('week', date)::date::text" : "date::text"} as x,
      sum(clicks) as clicks, sum(impressions) as impressions
    from gsc_site_daily
    where property_id = $1 and date > $2::date - $3::int and date <= $2::date
    group by 1 ${weekly ? "having count(distinct date) = 7" : ""} order by 1`, [id, end, RANGE_DAYS[range]]);
}

export async function topQueries(id: string, end: string | null, range: Range, limit = 15) {
  if (!end) return [];
  return q<{ query: string; clicks: number; impressions: number; ctr: number; position: number }>(`
    select query, sum(clicks) as clicks, sum(impressions) as impressions,
      sum(clicks)::numeric / nullif(sum(impressions), 0) as ctr,
      sum(position * impressions) / nullif(sum(impressions), 0) as position
    from gsc_query_daily
    where property_id = $1 and date > $2::date - $3::int and date <= $2::date
    group by query order by clicks desc, impressions desc limit $4`, [id, end, RANGE_DAYS[range], limit]);
}

export async function topPages(id: string, end: string | null, range: Range, limit = 15) {
  if (!end) return [];
  return q<{ page: string; clicks: number; impressions: number; ctr: number; position: number }>(`
    select page, sum(clicks) as clicks, sum(impressions) as impressions,
      sum(clicks)::numeric / nullif(sum(impressions), 0) as ctr,
      sum(position * impressions) / nullif(sum(impressions), 0) as position
    from gsc_page_totals_daily
    where property_id = $1 and date > $2::date - $3::int and date <= $2::date
    group by page order by clicks desc, impressions desc limit $4`, [id, end, RANGE_DAYS[range], limit]);
}

export async function opportunities(id: string) {
  const [striking, lowCtr, cannibal] = await Promise.all([
    q<{ query: string; page: string; clicks: number; impressions: number; avg_position: number }>(
      `select query, page, clicks, impressions, avg_position from v_striking_distance
       where property_id = $1 order by impressions desc limit 10`, [id]),
    q<{ page: string; clicks: number; impressions: number; ctr: number; avg_position: number }>(
      `select page, clicks, impressions, ctr, avg_position from v_low_ctr_pages
       where property_id = $1 order by impressions desc limit 10`, [id]),
    q<{ query: string; competing_pages: number; impressions: number; pages: string[] }>(
      `select query, competing_pages, impressions, pages from v_cannibalization
       where property_id = $1 order by impressions desc limit 10`, [id]),
  ]);
  return { striking, lowCtr, cannibal };
}

export async function crawlSummary(id: string) {
  // issues counts only issues not covered by crawl_ignore (migration 009).
  const [latest] = await q<{ id: number; finished_at: string; urls: number; issues: number }>(
    `select l.id, l.finished_at::date::text as finished_at, l.urls,
       (select count(*) from v_crawl_issues_active i where i.run_id = l.id) as issues
     from v_crawl_latest l where l.property_id = $1`, [id]);
  if (!latest) return null;
  const [trend, priority, changes] = await Promise.all([
    q<{ issue: string; severity: string; current_count: number; previous_count: number }>(
      `select issue, severity, current_count, previous_count from v_crawl_issue_trend where property_id = $1`, [id]),
    q<{ url: string; issue: string; severity: string; detail: string | null; impressions_28d: number; clicks_28d: number }>(
      `select url, issue, severity, detail, impressions_28d, clicks_28d from v_crawl_priority
       where property_id = $1
       order by case severity when 'high' then 0 when 'medium' then 1 else 2 end, impressions_28d desc
       limit 25`, [id]),
    q<{ change: string; n: number }>(
      `select change, count(*) as n from v_crawl_issue_changes where property_id = $1 group by change`, [id]),
  ]);
  const [{ runs }] = await q<{ runs: number }>(
    `select count(*) as runs from crawl_runs where property_id = $1 and status = 'ok'`, [id]);
  return { latest, trend, priority, changes: runs > 1 ? changes : [], runs };
}

export async function ga4Organic(id: string, end: string | null, range: Range) {
  if (!end) return null;
  const [k] = await q<{ cur: number | null; prev: number | null; cur_key: number | null; prev_key: number | null }>(`
    select
      sum(sessions) filter (where date > $2::date - 28) as cur,
      sum(sessions) filter (where date <= $2::date - 28) as prev,
      sum(conversions) filter (where date > $2::date - 28) as cur_key,
      sum(conversions) filter (where date <= $2::date - 28) as prev_key
    from ga4_daily
    where property_id = $1 and channel = 'Organic Search' and date > $2::date - 56 and date <= $2::date`, [id, end]);
  const weekly = range === "16m";
  const series = await q<{ x: string; sessions: number }>(`
    select ${weekly ? "date_trunc('week', date)::date::text" : "date::text"} as x, sum(sessions) as sessions
    from ga4_daily
    where property_id = $1 and channel = 'Organic Search' and date > $2::date - $3::int and date <= $2::date
    group by 1 order by 1`, [id, end, RANGE_DAYS[range]]);
  return { ...k, series };
}

export type AuditRow = {
  page: string; status: string; clicks_12m: number; impressions_12m: number; position_12m: number | null;
  impressions_90d: number; impressions_prev_90d: number; last_seen: string | null;
  shared_queries: number; overlapping_pages: number; status_code: number | null;
  indexability_status: string | null; redirect_url: string | null; unique_inlinks: number | null;
};

// Returns null when migration 005 (v_content_audit) has not been applied yet.
export async function contentAudit(id: string, limit = 60): Promise<AuditRow[] | null> {
  try {
    return await q<AuditRow>(`
      select page, status, clicks_12m, impressions_12m, position_12m, impressions_90d, impressions_prev_90d,
        last_seen::text as last_seen, shared_queries, overlapping_pages, status_code,
        indexability_status, redirect_url, unique_inlinks
      from v_content_audit where property_id = $1
      order by impressions_12m desc limit $2`, [id, limit]);
  } catch (e) {
    if (e instanceof Error && /v_content_audit/.test(e.message)) return null;
    throw e;
  }
}

export type JobState = "never" | "failed" | "overdue" | "due" | "upcoming" | "ok";
export type JobRow = {
  id: number; property_id: string; domain: string; client: string | null;
  slug: string; task: string; lane: string; cadence: string; owner: string;
  run_source: string; notes: string | null;
  last_run_at: string | null; last_status: string | null; last_note: string | null;
  next_due: string | null; state: JobState; due_day: number | null;
};

// Every active job with its last run and state (from v_job_status, migration 007).
export async function listJobs(propertyId?: string) {
  return q<JobRow>(`
    select id, property_id, domain, client, slug, task, lane, cadence::text as cadence, owner,
      run_source, notes, last_run_at::date::text as last_run_at, last_status, last_note,
      next_due::date::text as next_due, state, due_day
    from v_job_status
    where ($1::uuid is null or property_id = $1::uuid)
    order by
      case state when 'failed' then 0 when 'overdue' then 1 when 'never' then 2 when 'due' then 3 when 'upcoming' then 4 else 5 end,
      client nulls last, domain, next_due nulls first, task`, [propertyId ?? null]);
}

export type CwvField = {
  scope: "origin" | "url"; url: string; form_factor: "ALL" | "PHONE" | "DESKTOP"; as_of: string;
  lcp_p75_ms: number | null; inp_p75_ms: number | null; cls_p75: number | null; ttfb_p75_ms: number | null;
  lcp_rating: string | null; inp_rating: string | null; cls_rating: string | null; passes: boolean | null;
};
export type PsiAudit = {
  id: string; title: string; display: string | null; score: number | null;
  ms: number | null; kb: number | null; cls: number | null; metrics: string[];
};
export type PsiRow = {
  url: string; run_on: string;
  m_perf: number | null; m_lcp: number | null; m_cls: number | null; m_tbt: number | null; m_err: string | null;
  m_runs: number | null; m_min: number | null; m_max: number | null;
  m_lcp_el: string | null; m_cls_culprits: string[] | null; m_audits: PsiAudit[] | null;
  d_perf: number | null; d_lcp: number | null; d_err: string | null;
};

// Core Web Vitals: latest CrUX field data and the latest PageSpeed lab run per page (migration 008).
export async function coreWebVitals(id: string) {
  try {
    const [field, lab] = await Promise.all([
      q<CwvField>(`
        select scope, url, form_factor, as_of::text as as_of, lcp_p75_ms, inp_p75_ms, cls_p75, ttfb_p75_ms,
          lcp_rating, inp_rating, cls_rating, passes
        from v_cwv_latest where property_id = $1
        order by scope, url, case form_factor when 'ALL' then 0 when 'PHONE' then 1 else 2 end`, [id]),
      q<PsiRow>(`
        with last as (select max(run_on) as d from psi_runs where property_id = $1)
        select r.url, r.run_on::text as run_on,
          max(r.performance) filter (where strategy = 'mobile')  as m_perf,
          max(r.lcp_ms)      filter (where strategy = 'mobile')  as m_lcp,
          max(r.cls)         filter (where strategy = 'mobile')  as m_cls,
          max(r.tbt_ms)      filter (where strategy = 'mobile')  as m_tbt,
          max(r.error)       filter (where strategy = 'mobile')  as m_err,
          max(r.runs)        filter (where strategy = 'mobile')  as m_runs,
          max(r.perf_min)    filter (where strategy = 'mobile')  as m_min,
          max(r.perf_max)    filter (where strategy = 'mobile')  as m_max,
          max(r.lcp_element) filter (where strategy = 'mobile')  as m_lcp_el,
          (array_agg(r.cls_culprits) filter (where strategy = 'mobile'))[1] as m_cls_culprits,
          (array_agg(r.audits)       filter (where strategy = 'mobile'))[1] as m_audits,
          max(r.performance) filter (where strategy = 'desktop') as d_perf,
          max(r.lcp_ms)      filter (where strategy = 'desktop') as d_lcp,
          max(r.error)       filter (where strategy = 'desktop') as d_err
        from psi_runs r, last
        where r.property_id = $1 and r.run_on = last.d
        group by r.url, r.run_on
        order by m_perf asc nulls last, r.url`, [id]),
    ]);
    return { field, lab };
  } catch {
    return null; // tables not created yet
  }
}


// Leads: GA4 key events by week, against sessions. A week with more events than sessions
// is flagged as suspect (a tag firing on page load or on every click, not real enquiries).
export type LeadWeek = { week: string; sessions: number; events: Record<string, number>; total: number; suspect: boolean };
export async function leads(id: string, end: string | null, weeks = 16) {
  if (!end) return null;
  const rows = await q<{ week: string; event_name: string | null; n: number | null; sessions: number }>(`
    with w as (
      select generate_series(date_trunc('week', $2::date - ($3::int * 7 - 7)), date_trunc('week', $2::date), interval '7 days')::date as week
    ), s as (
      select date_trunc('week', date)::date as week, sum(sessions) as sessions
      from ga4_daily where property_id = $1 and date <= $2::date group by 1
    ), e as (
      select date_trunc('week', date)::date as week, event_name, sum(event_count) as n
      from ga4_events_daily where property_id = $1 and date <= $2::date group by 1, 2
    )
    select w.week::text as week, e.event_name, e.n, coalesce(s.sessions, 0) as sessions
    from w left join s using (week) left join e using (week)
    order by w.week desc, e.event_name`, [id, end, weeks]);
  const names = [...new Set(rows.map((r) => r.event_name).filter((n): n is string => !!n))].sort();
  const byWeek = new Map<string, LeadWeek>();
  for (const r of rows) {
    const w = byWeek.get(r.week) ?? { week: r.week, sessions: r.sessions, events: {}, total: 0, suspect: false };
    if (r.event_name) {
      w.events[r.event_name] = r.n ?? 0;
      w.total += r.n ?? 0;
    }
    byWeek.set(r.week, w);
  }
  const weeksOut = [...byWeek.values()].map((w) => ({
    ...w, suspect: Object.values(w.events).some((n) => n > w.sessions && n > 5),
  }));
  const [t] = await q<{ cur: number | null; prev: number | null }>(`
    select sum(event_count) filter (where date > $2::date - 28) as cur,
           sum(event_count) filter (where date <= $2::date - 28) as prev
    from ga4_events_daily
    where property_id = $1 and event_name = 'generate_lead' and date > $2::date - 56 and date <= $2::date`, [id, end]);
  return { names, weeks: weeksOut, lead28: t?.cur ?? 0, leadPrev28: t?.prev ?? 0 };
}

// Backlinks: latest totals per provider and links first seen in the last 90 days, with spam signals.
export type BacklinkRow = {
  source_url: string; source_domain: string | null; target_url: string; anchor_text: string | null;
  nofollow: boolean | null; source_domain_authority: number | null; source_spam_score: number | null;
  first_seen: string | null; lost_at: string | null; provider: string; spam: boolean;
};
const SPAM_SQL = `(coalesce(b.source_spam_score, 0) >= 30
  or b.source_url ~* '(website-list-[0-9]+|/dir/backlinks-for-seo|/all/[0-9]+/[0-9]+\\.html|pages\\.dev/)'
  or b.anchor_text ~* '(backlinks?|outrank|domain authority|pbn|elearnning)')`;
export async function backlinks(id: string) {
  try {
    const [metrics, recent, counts] = await Promise.all([
      q<{ provider: string; as_of: string; domain_authority: number | null; linking_root_domains: number | null; external_backlinks: number | null }>(`
        select distinct on (m.provider) m.provider, m.as_of::text as as_of, m.domain_authority,
          m.linking_root_domains, m.external_backlinks
        from backlink_metrics m join link_targets t on t.id = m.target_id
        where t.property_id = $1 and not t.is_competitor
        order by m.provider, m.as_of desc`, [id]),
      q<BacklinkRow>(`
        select b.source_url, b.source_domain, b.target_url, b.anchor_text, b.nofollow,
          b.source_domain_authority, b.source_spam_score, b.first_seen::text as first_seen,
          b.lost_at::text as lost_at, b.provider, ${SPAM_SQL} as spam
        from backlinks b join link_targets t on t.id = b.target_id
        where t.property_id = $1 and not t.is_competitor and b.first_seen > current_date - 90
        order by b.first_seen desc, b.source_domain_authority desc nulls last
        limit 40`, [id]),
      q<{ total: number; spam: number; lost: number; new90: number; spam90: number }>(`
        select count(*) as total, count(*) filter (where ${SPAM_SQL}) as spam,
          count(*) filter (where b.lost_at is not null) as lost,
          count(*) filter (where b.first_seen > current_date - 90) as new90,
          count(*) filter (where b.first_seen > current_date - 90 and ${SPAM_SQL}) as spam90
        from backlinks b join link_targets t on t.id = b.target_id
        where t.property_id = $1 and not t.is_competitor`, [id]),
    ]);
    return { metrics, recent, counts: counts[0] };
  } catch {
    return null;
  }
}

export type WorkRow = { id: number; done_on: string; category: string; page: string | null; description: string; hours: number | null };
export async function workLog(id: string, limit = 30) {
  const [rows, [tot]] = await Promise.all([
    q<WorkRow>(`
      select id, done_on::text as done_on, category, page, description, hours
      from work_log where property_id = $1 order by done_on desc, id desc limit $2`, [id, limit]),
    q<{ month_hours: number | null; month_items: number }>(`
      select sum(hours) as month_hours, count(*) as month_items
      from work_log where property_id = $1 and done_on >= date_trunc('month', current_date)`, [id]),
  ]);
  return { rows, monthHours: tot?.month_hours ?? 0, monthItems: tot?.month_items ?? 0 };
}

// Daily page checker (migration 012): what the key pages look like now, and what changed.
export type PageChange = {
  url: string; field: string; old_value: string | null; new_value: string | null; severity: string; detected_on: string;
};
export async function pageChecks(id: string, days = 30) {
  try {
    const [[summary], changes, problems] = await Promise.all([
      q<{ pages: number; last_checked: string | null; errors: number; not_ok: number; noindex: number }>(`
        select count(*) as pages, max(checked_at)::text as last_checked,
          count(*) filter (where error is not null) as errors,
          count(*) filter (where error is null and status_code <> 200) as not_ok,
          count(*) filter (where robots ilike '%noindex%') as noindex
        from v_page_check_latest l
        where l.property_id = $1
          and exists (select 1 from page_watch w where w.property_id = l.property_id and w.url = l.url and w.active)`, [id]),
      q<PageChange>(`
        select url, field, old_value, new_value, severity, detected_on::text as detected_on
        from page_changes where property_id = $1 and detected_on > current_date - $2::int
        order by detected_on desc, case severity when 'high' then 0 when 'medium' then 1 else 2 end, url
        limit 100`, [id, days]),
      q<{ url: string; status_code: number | null; error: string | null; robots: string | null }>(`
        select l.url, l.status_code, l.error, l.robots from v_page_check_latest l
        join page_watch w on w.property_id = l.property_id and w.url = l.url and w.active
        where l.property_id = $1 and (l.error is not null or l.status_code <> 200 or l.robots ilike '%noindex%')
        order by l.url`, [id]),
    ]);
    return { summary, changes, problems };
  } catch {
    return null; // migration 012 not applied
  }
}

// Bing Webmaster Tools: search performance from the API (edge function bing-performance)
// and AI Performance (Copilot citations) loaded monthly from the BWT interface.
export type BingData = {
  totals: { clicks: number; impressions: number; prev_clicks: number; prev_impressions: number; end: string | null };
  series: { x: string; clicks: number; impressions: number }[];
  queries: { query: string; clicks: number; impressions: number; position: number | null }[];
  ai: {
    series: { x: string; citations: number }[];
    total: number;
    period: { start: string; end: string } | null;
    pages: { page: string; citations: number }[];
    grounding: { query: string; intent: string | null; topic: string | null; citations: number; citation_share: number | null }[];
  };
};

export async function bing(id: string): Promise<BingData | null> {
  try {
    const [tot, series, queries, aiSeries, period] = await Promise.all([
      q<BingData["totals"]>(`
        with e as (select max(date) as end from bing_site_daily where property_id = $1)
        select coalesce(sum(clicks) filter (where date > e.end - 28), 0) as clicks,
          coalesce(sum(impressions) filter (where date > e.end - 28), 0) as impressions,
          coalesce(sum(clicks) filter (where date <= e.end - 28 and date > e.end - 56), 0) as prev_clicks,
          coalesce(sum(impressions) filter (where date <= e.end - 28 and date > e.end - 56), 0) as prev_impressions,
          e.end::text as end
        from e left join bing_site_daily d on d.property_id = $1
        group by e.end`, [id]),
      q<BingData["series"][number]>(`
        select date::text as x, clicks, impressions from bing_site_daily
        where property_id = $1 and date > (select max(date) from bing_site_daily where property_id = $1) - 90
        order by date`, [id]),
      q<BingData["queries"][number]>(`
        select query, sum(clicks) as clicks, sum(impressions) as impressions,
          sum(avg_impression_position * impressions) / nullif(sum(impressions), 0) as position
        from bing_query_weekly
        where property_id = $1 and week_date > (select max(week_date) from bing_query_weekly where property_id = $1) - 28
        group by query order by clicks desc, impressions desc limit 15`, [id]),
      q<BingData["ai"]["series"][number]>(`
        select date::text as x, citations from bing_ai_citations_daily
        where property_id = $1 order by date`, [id]),
      q<{ start: string; end: string }>(`
        select period_start::text as start, period_end::text as end from bing_ai_cited_pages
        where property_id = $1 order by period_end desc, period_start limit 1`, [id]),
    ]);
    const p = period[0] ?? null;
    const [pages, grounding] = p ? await Promise.all([
      q<BingData["ai"]["pages"][number]>(`
        select page, citations from bing_ai_cited_pages
        where property_id = $1 and period_start = $2 and period_end = $3 order by citations desc`, [id, p.start, p.end]),
      q<BingData["ai"]["grounding"][number]>(`
        select query, intent, topic, citations, citation_share from bing_ai_grounding_queries
        where property_id = $1 and period_start = $2 and period_end = $3 order by citations desc`, [id, p.start, p.end]),
    ]) : [[], []];
    const t = tot[0];
    if (!t?.end && aiSeries.length === 0) return null;
    return {
      totals: t ?? { clicks: 0, impressions: 0, prev_clicks: 0, prev_impressions: 0, end: null },
      series, queries,
      ai: { series: aiSeries, total: aiSeries.reduce((s, r) => s + r.citations, 0), period: p, pages, grounding },
    };
  } catch {
    return null;
  }
}
