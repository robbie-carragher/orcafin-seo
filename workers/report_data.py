"""Builds the data pack for a client's monthly report.

    python -m workers.report_data --domain artonetranslations.com --month 2026-10

Writes reports/<domain>-<YYYY-MM>.json with every number the monthly report uses:
sitewide context, qualified (tool-intent excluded) search traffic, service pages,
keyword watchlist, enquiries, biggest movers, technical status, and the work log.
Compares the month with the previous calendar month. Narrative is written later
(by the monthly report skill) from this file; nothing here is estimated.
"""
import argparse
import json
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from .common.config import ROOT, db

ENQUIRY_EVENTS = ["generate_lead", "phone_click", "email_click"]
NON_KEY_EVENTS = ["form_submit_attempt", "cta_click"]


def month_bounds(ym: str) -> tuple[date, date]:
    start = datetime.strptime(ym, "%Y-%m").date().replace(day=1)
    nxt = (start.replace(day=28) + timedelta(days=4)).replace(day=1)
    return start, nxt - timedelta(days=1)


def prev_month(ym: str) -> str:
    start, _ = month_bounds(ym)
    return (start - timedelta(days=1)).strftime("%Y-%m")


def rows(conn, sql: str, params: dict) -> list[dict]:
    cur = conn.execute(sql, params)
    cols = [c.name for c in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def one(conn, sql: str, params: dict) -> dict:
    r = rows(conn, sql, params)
    return r[0] if r else {}


def jsonable(o):
    if isinstance(o, Decimal):
        return round(float(o), 4)
    if isinstance(o, (date, datetime)):
        return o.isoformat()
    raise TypeError(type(o))


# SQL ------------------------------------------------------------------------

# Builds a boolean "is tool intent" expression for gsc_query_daily.q.
TOOL_INTENT = """exists (select 1 from query_exclusions x
                 where (x.property_id is null or x.property_id = %(pid)s) and q.query ~* x.pattern)"""

PERIODS = """case when date between %(cs)s and %(ce)s then 'cur'
                  when date between %(ps)s and %(pe)s then 'prev' end"""


def sitewide(conn, p):
    gsc = rows(conn, f"""
        select {PERIODS} as period, sum(clicks) clicks, sum(impressions) impressions,
               sum(clicks)::numeric / nullif(sum(impressions), 0) ctr,
               sum(position * impressions) / nullif(sum(impressions), 0) position
        from gsc_site_daily where property_id = %(pid)s and date between %(ps)s and %(ce)s
        group by 1""", p)
    qualified = rows(conn, f"""
        select {PERIODS} as period,
          sum(clicks) filter (where not {TOOL_INTENT}) clicks,
          sum(impressions) filter (where not {TOOL_INTENT}) impressions,
          sum(impressions) filter (where {TOOL_INTENT}) tool_intent_impressions,
          sum(clicks) filter (where {TOOL_INTENT}) tool_intent_clicks,
          count(distinct query) filter (where not {TOOL_INTENT} and impressions > 0) queries
        from gsc_query_daily q where property_id = %(pid)s and date between %(ps)s and %(ce)s
        group by 1""", p)
    channels = rows(conn, f"""
        select channel,
          sum(sessions) filter (where date between %(cs)s and %(ce)s) sessions,
          sum(sessions) filter (where date between %(ps)s and %(pe)s) prev_sessions,
          sum(engaged_sessions) filter (where date between %(cs)s and %(ce)s) engaged_sessions,
          sum(conversions) filter (where date between %(cs)s and %(ce)s) key_events
        from ga4_daily where property_id = %(pid)s and date between %(ps)s and %(ce)s
        group by channel order by sessions desc nulls last""", p)
    by = lambda lst: {r.pop("period"): r for r in lst if r.get("period")}
    return {"search_console": by(gsc), "qualified_search": by(qualified), "ga4_channels": channels}


def service_pages(conn, p):
    pages = rows(conn, "select path, label from service_pages where property_id = %(pid)s order by sort", p)
    out = []
    for sp in pages:
        q = {**p, "path": sp["path"]}
        gsc = rows(conn, f"""
            select {PERIODS} as period, sum(clicks) clicks, sum(impressions) impressions,
                   sum(position * impressions) / nullif(sum(impressions), 0) position
            from gsc_page_daily
            where property_id = %(pid)s and date between %(ps)s and %(ce)s
              and rtrim(regexp_replace(page, '^https?://[^/]+', ''), '/') = rtrim(%(path)s, '/')
            group by 1""", q)
        ga4 = rows(conn, f"""
            select {PERIODS} as period, sum(sessions) sessions,
                   sum(sessions) filter (where channel = 'Organic Search') organic_sessions,
                   sum(engaged_sessions) engaged_sessions
            from ga4_daily
            where property_id = %(pid)s and date between %(ps)s and %(ce)s
              and rtrim(split_part(landing_page, '?', 1), '/') = rtrim(%(path)s, '/')
            group by 1""", q)
        enq = one(conn, """
            select coalesce(sum(event_count), 0) enquiries from ga4_events_daily
            where property_id = %(pid)s and date between %(cs)s and %(ce)s and event_name = any(%(ev)s)
              and rtrim(split_part(landing_page, '?', 1), '/') = rtrim(%(path)s, '/')""",
                  {**q, "ev": ENQUIRY_EVENTS})
        top_queries = rows(conn, f"""
            select query, sum(clicks) clicks, sum(impressions) impressions,
                   sum(position * impressions) / nullif(sum(impressions), 0) position
            from gsc_query_daily q
            where property_id = %(pid)s and date between %(cs)s and %(ce)s and not {TOOL_INTENT}
              and rtrim(regexp_replace(page, '^https?://[^/]+', ''), '/') = rtrim(%(path)s, '/')
            group by query order by impressions desc limit 5""", q)
        issues = rows(conn, """
            select i.issue, i.severity, i.detail from crawl_issues i join v_crawl_latest l on l.id = i.run_id
            where i.property_id = %(pid)s
              and rtrim(regexp_replace(i.url, '^https?://[^/]+', ''), '/') = rtrim(%(path)s, '/')""", q)
        g = {r.pop("period"): r for r in gsc if r.get("period")}
        a = {r.pop("period"): r for r in ga4 if r.get("period")}
        out.append({**sp, "search_console": g, "ga4": a, "enquiries_landing_here": enq.get("enquiries", 0),
                    "top_queries": top_queries, "crawl_issues": issues})
    return out


def watchlist(conn, p):
    kws = rows(conn, """select keyword, owning_page, kind from watchlist_keywords
                        where property_id = %(pid)s and active order by sort""", p)
    out = []
    for k in kws:
        q = {**p, "kw": k["keyword"].lower()}
        stats = rows(conn, f"""
            select {PERIODS} as period, sum(clicks) clicks, sum(impressions) impressions,
                   sum(position * impressions) / nullif(sum(impressions), 0) position
            from gsc_query_daily
            where property_id = %(pid)s and date between %(ps)s and %(ce)s and lower(query) = %(kw)s
            group by 1""", q)
        pages = rows(conn, """
            select regexp_replace(page, '^https?://[^/]+', '') path, sum(impressions) impressions,
                   sum(position * impressions) / nullif(sum(impressions), 0) position
            from gsc_query_daily
            where property_id = %(pid)s and date between %(cs)s and %(ce)s and lower(query) = %(kw)s
            group by 1 order by impressions desc limit 3""", q)
        s = {r.pop("period"): r for r in stats if r.get("period")}
        cur_pos, prev_pos = (s.get("cur") or {}).get("position"), (s.get("prev") or {}).get("position")
        top = pages[0]["path"] if pages else None
        out.append({**k, "current": s.get("cur"), "previous": s.get("prev"),
                    # positive = moved up (better), negative = dropped
                    "position_change": round(float(prev_pos) - float(cur_pos), 1) if cur_pos and prev_pos else None,
                    "ranking_pages": pages,
                    "owner_is_top_page": (top or "").rstrip("/") == k["owning_page"].rstrip("/") if top else None,
                    "visible_in_gsc": bool(s.get("cur"))})
    return out


def enquiries(conn, p):
    by_event = rows(conn, """
        select event_name,
          sum(event_count) filter (where date between %(cs)s and %(ce)s) current,
          sum(event_count) filter (where date between %(ps)s and %(pe)s) previous
        from ga4_events_daily where property_id = %(pid)s and date between %(ps)s and %(ce)s
        group by event_name order by event_name""", p)
    by_page = rows(conn, """
        select split_part(landing_page, '?', 1) landing_page, event_name, sum(event_count) count
        from ga4_events_daily
        where property_id = %(pid)s and date between %(cs)s and %(ce)s and event_name = any(%(ev)s)
        group by 1, 2 order by count desc limit 20""", {**p, "ev": ENQUIRY_EVENTS})
    # Co-firing check: if phone_click and email_click land on the same day and page as
    # generate_lead most of the time, one action is firing all three tags and summing
    # them would triple-count. Then generate_lead alone is the enquiry count.
    cofire = one(conn, """
        with g as (
          select date, landing_page, event_name, sum(event_count) n from ga4_events_daily
          where property_id = %(pid)s and date between %(cs)s and %(ce)s and event_name = any(%(ev)s)
          group by 1, 2, 3)
        select count(*) filter (where event_name = 'generate_lead') leads,
               count(*) filter (where event_name = 'generate_lead' and exists (
                 select 1 from g g2 where g2.date = g.date and g2.landing_page = g.landing_page
                   and g2.event_name = 'phone_click')
                 and exists (select 1 from g g3 where g3.date = g.date and g3.landing_page = g.landing_page
                   and g3.event_name = 'email_click')) co_fired
        from g""", {**p, "ev": ENQUIRY_EVENTS})
    leads, co = cofire.get("leads") or 0, cofire.get("co_fired") or 0
    co_rate = (co / leads) if leads else 0.0
    get = lambda name, key: next(((r[key] or 0) for r in by_event if r["event_name"] == name), 0)
    if co_rate >= 0.5:
        total_cur, total_prev = get("generate_lead", "current"), get("generate_lead", "previous")
        method = "generate_lead only (phone_click and email_click fire together with it, so they are not added)"
    else:
        total_cur = sum(get(e, "current") for e in ENQUIRY_EVENTS)
        total_prev = sum(get(e, "previous") for e in ENQUIRY_EVENTS)
        method = "generate_lead + phone_click + email_click"
    return {
        "counted_events": ENQUIRY_EVENTS,
        "not_counted_events": NON_KEY_EVENTS,
        "count_method": method,
        "co_fire_rate": round(co_rate, 2),
        "total_current": total_cur,
        "total_previous": total_prev,
        "by_event": by_event,
        "by_landing_page": by_page,
        "events_data_present": bool(by_event),
    }


def movers(conn, p):
    def diff(dim: str, table: str, extra: str = ""):
        base = f"""
            with t as (
              select {dim} k,
                sum(clicks) filter (where date between %(cs)s and %(ce)s) c_cur,
                sum(clicks) filter (where date between %(ps)s and %(pe)s) c_prev,
                sum(impressions) filter (where date between %(cs)s and %(ce)s) i_cur,
                sum(impressions) filter (where date between %(ps)s and %(pe)s) i_prev
              from {table} q where property_id = %(pid)s and date between %(ps)s and %(ce)s {extra}
              group by 1)
            select k, coalesce(c_cur,0) clicks, coalesce(c_prev,0) prev_clicks,
                   coalesce(i_cur,0) impressions, coalesce(i_prev,0) prev_impressions,
                   coalesce(i_cur,0) - coalesce(i_prev,0) impressions_change,
                   coalesce(c_cur,0) - coalesce(c_prev,0) clicks_change
            from t"""
        return {
            "impressions_gained": rows(conn, base + " order by impressions_change desc limit 5", p),
            "impressions_lost": rows(conn, base + " order by impressions_change asc limit 5", p),
            "clicks_gained": rows(conn, base + " where coalesce(c_cur,0) - coalesce(c_prev,0) > 0 order by clicks_change desc limit 5", p),
            "clicks_lost": rows(conn, base + " where coalesce(c_cur,0) - coalesce(c_prev,0) < 0 order by clicks_change asc limit 5", p),
        }
    return {
        "pages": diff("regexp_replace(page, '^https?://[^/]+', '')", "gsc_page_daily"),
        "queries": diff("query", "gsc_query_daily", f"and not {TOOL_INTENT}"),
    }


def technical(conn, p):
    latest = one(conn, """select id, finished_at, urls, issues from v_crawl_latest where property_id = %(pid)s""", p)
    if not latest:
        return {"crawled": False}
    q = {**p, "run": latest["id"]}
    return {
        "crawled": True,
        "latest_crawl": latest,
        "crawl_count": one(conn, "select count(*) n from crawl_runs where property_id = %(pid)s and status = 'ok'", p)["n"],
        "issue_counts": rows(conn, """select issue, severity, current_count, previous_count
                                      from v_crawl_issue_trend where property_id = %(pid)s
                                      order by case severity when 'high' then 0 when 'medium' then 1 else 2 end,
                                               current_count desc""", p),
        "changes": rows(conn, """select change, issue, url from v_crawl_issue_changes
                                 where property_id = %(pid)s order by change, issue""", p),
        "high_and_medium": rows(conn, """select url, issue, severity, detail, impressions_28d, clicks_28d
                                         from v_crawl_priority where property_id = %(pid)s and severity in ('high','medium')
                                         order by case severity when 'high' then 0 else 1 end, impressions_28d desc""", q),
        "top_low_severity_by_impressions": rows(conn, """select url, issue, detail, impressions_28d
                                         from v_crawl_priority where property_id = %(pid)s and severity = 'low'
                                           and issue <> 'blocked_by_robots'
                                         order by impressions_28d desc limit 10""", q),
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--domain", required=True)
    ap.add_argument("--month", help="YYYY-MM (default: last full month)")
    args = ap.parse_args()

    today = datetime.now(timezone.utc).date()
    month = args.month or (today.replace(day=1) - timedelta(days=1)).strftime("%Y-%m")
    cs, ce = month_bounds(month)
    pm = prev_month(month)
    ps, pe = month_bounds(pm)

    with db() as conn:
        site = one(conn, """
            select p.id, p.domain, p.gsc_site_url, p.ga4_property_id, c.name client
            from properties p left join clients c on c.id = p.client_id
            where p.domain = %(d)s and p.active order by (p.gsc_site_url is not null) desc limit 1""",
                   {"d": args.domain})
        if not site:
            raise SystemExit(f"No active site {args.domain}")
        p = {"pid": site["id"], "cs": cs, "ce": ce, "ps": ps, "pe": pe}

        fresh = one(conn, """
            select (select max(date) from gsc_site_daily where property_id = %(pid)s) gsc_through,
                   (select min(date) from gsc_site_daily where property_id = %(pid)s) gsc_from,
                   (select max(date) from ga4_daily where property_id = %(pid)s) ga4_through,
                   (select max(date) from ga4_events_daily where property_id = %(pid)s) events_through""", p)
        work = rows(conn, """select done_on, category, page, description, hours from work_log
                             where property_id = %(pid)s and done_on between %(cs)s and %(ce)s
                             order by done_on""", p)

        gsc_url = site["gsc_site_url"] or ""
        checks = []
        if gsc_url.startswith("http://"):
            checks.append("GSC data is from a legacy http:// property; it undercounts badly. Switch to the domain or https:// property.")
        checks.append("GSC property: " + (gsc_url or "none") +
                      (" (URL-prefix property: www and http variants are excluded)" if gsc_url.startswith("https://") else ""))
        if not fresh.get("gsc_through") or fresh["gsc_through"] < ce:
            checks.append(f"Search Console data only runs to {fresh.get('gsc_through')}; {month} is incomplete.")
        if not site["ga4_property_id"]:
            checks.append("GA4 is not linked: no sessions or enquiry data.")
        elif not fresh.get("events_through"):
            checks.append("No GA4 enquiry events stored yet: run python -m workers.ga4_ingest.")
        if not work:
            checks.append("Work log is empty for this month: section 5 needs Robbie's notes or Toggl entries.")
        manual = rows(conn, """
            with m as (
              select metric, source, as_of, value, note,
                     row_number() over (partition by source, metric order by as_of desc) rn
              from manual_metrics
              where property_id = %(pid)s and as_of <= %(ce)s + interval '15 days')
            select c.source, c.metric, c.as_of, c.value, c.note,
                   pv.as_of previous_as_of, pv.value previous_value
            from m c left join m pv on pv.source = c.source and pv.metric = c.metric and pv.rn = 2
            where c.rn = 1 order by c.source, c.metric""", p)
        if not any(m["metric"] == "domain_rating" for m in manual):
            checks.append("Backlinks and Domain Rating are not in the database (Ahrefs API not on current plan): add from Ahrefs manually.")
        else:
            dr = next(m for m in manual if m["metric"] == "domain_rating")
            checks.append(f"Ahrefs figures entered by hand on {dr['as_of']} (DR {dr['value']}).")

        enq = enquiries(conn, p)
        if enq["co_fire_rate"] >= 0.5:
            checks.append(f"Enquiry tags co-fire: {int(enq['co_fire_rate'] * 100)}% of generate_lead hits have "
                          "phone_click and email_click on the same day and page. Counting generate_lead only. "
                          "Check the GTM triggers for phone_click (tel: links) and email_click (mailto: links).")
        lead_hist = rows(conn, """
            select to_char(date, 'YYYY-MM') m, sum(event_count) n from ga4_events_daily
            where property_id = %(pid)s and event_name = 'generate_lead' and date >= %(ps)s - interval '3 months'
              and date <= %(ce)s group by 1 order by 1""", p)
        cur_leads = next((r["n"] for r in lead_hist if r["m"] == month), 0) or 0
        spikes = [r for r in lead_hist if r["m"] != month and (r["n"] or 0) > max(50, 10 * max(cur_leads, 1))]
        if spikes:
            checks.append("generate_lead was implausibly high in " +
                          ", ".join(f"{r['m']} ({r['n']})" for r in spikes) +
                          ": a tracking misfire. Do not compare enquiries against those months.")
        enq["generate_lead_by_month"] = lead_hist

        pack = {
            "meta": {
                "client": site["client"], "domain": site["domain"], "month": month, "previous_month": pm,
                "period": [cs, ce], "previous_period": [ps, pe],
                "gsc_property": gsc_url, "ga4_property_id": site["ga4_property_id"],
                "data_through": fresh, "generated_at": datetime.now(timezone.utc),
            },
            "data_checks": checks,
            "sitewide": sitewide(conn, p),
            "service_pages": service_pages(conn, p),
            "watchlist": watchlist(conn, p),
            "enquiries": enq,
            "movers": movers(conn, p),
            "technical": technical(conn, p),
            "work_log": work,
            "manual_metrics": manual,
            "tool_intent_patterns": rows(conn, """select pattern, label from query_exclusions
                                                  where property_id is null or property_id = %(pid)s""", p),
        }

    out_dir = ROOT / "reports"
    out_dir.mkdir(exist_ok=True)
    path = out_dir / f"{site['domain']}-{month}.json"
    path.write_text(json.dumps(pack, default=jsonable, indent=2))
    sw = pack["sitewide"]["search_console"].get("cur") or {}
    print(f"Wrote {path}")
    print(f"  {month}: {sw.get('clicks', 0)} clicks, {sw.get('impressions', 0)} impressions, "
          f"{pack['enquiries']['total_current']} enquiries, {len(work)} work log entries")
    for c in checks:
        print(f"  ! {c}")


if __name__ == "__main__":
    main()
