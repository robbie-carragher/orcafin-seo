"""Core Web Vitals ingestion: CrUX field data + PageSpeed Insights lab tests.

Weekly:  python -m workers.cwv_ingest
Options: --domain artonetranslations.com   only one site
         --pages 8                         how many pages to test per site (default 8)
         --no-psi                          CrUX only (fast)

Needs PAGESPEED_API_KEY in .env, from a Google Cloud project with both
"PageSpeed Insights API" and "Chrome UX Report API" enabled.

Pages tested per site: the home page, the pages in service_pages, then the pages with
the most Search Console clicks in the latest 28 days, up to --pages.

CrUX only has data for sites and pages with enough Chrome traffic. A site or page
without enough traffic returns "not found"; that is recorded as no data, not an error.
"""
import argparse
import json
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone

from .common.config import db, require

CRUX_URL = "https://chromeuxreport.googleapis.com/v1/records:queryRecord"
PSI_URL = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed"
FORM_FACTORS = [None, "PHONE", "DESKTOP"]  # None = all devices
PSI_WORKERS = 4


class NoData(Exception):
    pass


def _short(err: str) -> str:
    """Pull the readable message out of a Google API error body."""
    try:
        body = json.loads(err.split(": ", 1)[1])
        e = body["error"]
        reason = next((d.get("reason") for d in e.get("details", []) if d.get("reason")), "")
        return f"{e.get('code')} {e.get('status', '')} {reason}: {e.get('message', '')}".strip()
    except Exception:
        return err[:300]


def _request(url: str, key: str, body: dict | None = None, timeout: int = 120) -> dict:
    # The key goes in a header, not the URL, so it never appears in logs.
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method="POST" if body is not None else "GET")
    req.add_header("X-Goog-Api-Key", key)
    if body is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:4000]
        if e.code == 404:
            raise NoData(detail) from None
        raise RuntimeError(f"HTTP {e.code}: {detail}") from None


# CrUX ------------------------------------------------------------------------

def _p75(metrics: dict, *names: str):
    for n in names:
        m = metrics.get(n)
        if m and "percentiles" in m:
            v = m["percentiles"].get("p75")
            return float(v) if v is not None else None
    return None


def _good(metrics: dict, name: str):
    h = (metrics.get(name) or {}).get("histogram")
    return float(h[0].get("density", 0)) if h else None


def parse_crux(resp: dict) -> dict:
    rec = resp["record"]
    m = rec.get("metrics", {})
    last = rec["collectionPeriod"]["lastDate"]
    return {
        "as_of": date(last["year"], last["month"], last["day"]),
        "lcp_p75_ms": _p75(m, "largest_contentful_paint"),
        "inp_p75_ms": _p75(m, "interaction_to_next_paint"),
        "cls_p75": _p75(m, "cumulative_layout_shift"),
        "fcp_p75_ms": _p75(m, "first_contentful_paint"),
        "ttfb_p75_ms": _p75(m, "experimental_time_to_first_byte", "time_to_first_byte"),
        "lcp_good": _good(m, "largest_contentful_paint"),
        "inp_good": _good(m, "interaction_to_next_paint"),
        "cls_good": _good(m, "cumulative_layout_shift"),
    }


def crux(key: str, origin: str | None = None, url: str | None = None, form_factor: str | None = None):
    body: dict = {"origin": origin} if origin else {"url": url}
    if form_factor:
        body["formFactor"] = form_factor
    try:
        return parse_crux(_request(CRUX_URL, key, body, timeout=30))
    except NoData:
        return None


# PageSpeed Insights ------------------------------------------------------------

def parse_psi(resp: dict) -> dict:
    lh = resp["lighthouseResult"]
    a = lh.get("audits", {})
    val = lambda k: (a.get(k) or {}).get("numericValue")
    return {
        "performance": (lh.get("categories", {}).get("performance") or {}).get("score"),
        "lcp_ms": val("largest-contentful-paint"),
        "cls": val("cumulative-layout-shift"),
        "tbt_ms": val("total-blocking-time"),
        "fcp_ms": val("first-contentful-paint"),
        "speed_index_ms": val("speed-index"),
    }


def psi(key: str, url: str, strategy: str) -> dict:
    qs = urllib.parse.urlencode({"url": url, "strategy": strategy, "category": "performance"})
    try:
        return {**parse_psi(_request(f"{PSI_URL}?{qs}", key, timeout=150)), "error": None}
    except Exception as e:  # one slow or failing page should not stop the run
        return {"performance": None, "lcp_ms": None, "cls": None, "tbt_ms": None,
                "fcp_ms": None, "speed_index_ms": None, "error": str(e)[:1000]}


# Sites and pages -----------------------------------------------------------------

def origin_of(domain: str, gsc_site_url: str | None) -> str:
    if gsc_site_url and gsc_site_url.startswith("http"):
        u = urllib.parse.urlparse(gsc_site_url)
        return f"{u.scheme}://{u.netloc}"
    return f"https://{domain}"


def pick_pages(conn, prop_id, origin: str, limit: int) -> list[str]:
    pages = [origin + "/"]
    for (path,) in conn.execute(
            "select path from service_pages where property_id = %s order by sort, id", (prop_id,)):
        pages.append(path if path.startswith("http") else origin + "/" + path.lstrip("/"))
    rows = conn.execute("""
        with e as (select max(date) as d from gsc_page_totals_daily where property_id = %s)
        select g.page from gsc_page_totals_daily g, e
        where g.property_id = %s and g.date > e.d - 28 and g.page not like '%%#%%'
        group by g.page order by sum(g.clicks) desc, sum(g.impressions) desc limit %s""",
        (prop_id, prop_id, limit * 2)).fetchall()
    pages += [r[0] for r in rows]
    # Domain properties include subdomains (e.g. demo sites); only test the main host.
    hosts = {urllib.parse.urlparse(origin).netloc.removeprefix("www.")}
    seen, out = set(), []
    for p in pages:
        norm = p.split("#")[0].split("?")[0]
        if urllib.parse.urlparse(norm).netloc.removeprefix("www.") not in hosts:
            continue
        if norm not in seen:
            seen.add(norm)
            out.append(norm)
    return out[:limit]


def ingest_site(conn, key, prop_id, domain, gsc_site_url, n_pages, run_psi) -> int:
    origin = origin_of(domain, gsc_site_url)
    pages = pick_pages(conn, prop_id, origin, n_pages)
    rows = 0

    def save_field(scope, url, ff, rec):
        conn.execute("""
            insert into cwv_field (property_id, as_of, scope, url, form_factor, lcp_p75_ms, inp_p75_ms,
              cls_p75, fcp_p75_ms, ttfb_p75_ms, lcp_good, inp_good, cls_good)
            values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            on conflict (property_id, as_of, scope, url, form_factor) do update set
              lcp_p75_ms = excluded.lcp_p75_ms, inp_p75_ms = excluded.inp_p75_ms, cls_p75 = excluded.cls_p75,
              fcp_p75_ms = excluded.fcp_p75_ms, ttfb_p75_ms = excluded.ttfb_p75_ms,
              lcp_good = excluded.lcp_good, inp_good = excluded.inp_good, cls_good = excluded.cls_good,
              fetched_at = now()""",
            (prop_id, rec["as_of"], scope, url, ff or "ALL", rec["lcp_p75_ms"], rec["inp_p75_ms"],
             rec["cls_p75"], rec["fcp_p75_ms"], rec["ttfb_p75_ms"],
             rec["lcp_good"], rec["inp_good"], rec["cls_good"]))

    # Site-wide field data. Try www. too, since CrUX keys on the exact origin.
    origins = [origin]
    host = urllib.parse.urlparse(origin).netloc
    origins.append(origin.replace("://www.", "://") if host.startswith("www.")
                   else origin.replace("://", "://www."))
    found = False
    crux_error = None
    try:
        for o in origins:
            for ff in FORM_FACTORS:
                rec = crux(key, origin=o, form_factor=ff)
                if rec:
                    save_field("origin", "", ff, rec)
                    rows += 1
                    found = True
            if found:
                break
        print(f"   CrUX site: {'data' if found else 'not enough traffic for field data'}")

        # Page-level field data (phone and desktop only; most small-site pages will have none).
        page_hits = 0
        for url in pages:
            for ff in ("PHONE", "DESKTOP"):
                rec = crux(key, url=url, form_factor=ff)
                if rec:
                    save_field("url", url, ff, rec)
                    rows += 1
                    page_hits += 1
        print(f"   CrUX pages: {page_hits} page/device combinations with data")
    except RuntimeError as e:
        # Usually the key can't use the Chrome UX Report API. Keep going with PageSpeed.
        crux_error = f"CrUX failed: {_short(str(e))}"
        print(f"   {crux_error}")

    if run_psi:
        jobs = [(u, s) for u in pages for s in ("mobile", "desktop")]
        with ThreadPoolExecutor(PSI_WORKERS) as ex:
            results = list(ex.map(lambda j: psi(key, *j), jobs))
        errors = 0
        for (url, strategy), r in zip(jobs, results):
            conn.execute("""
                insert into psi_runs (property_id, run_on, url, strategy, performance, lcp_ms, cls,
                  tbt_ms, fcp_ms, speed_index_ms, error)
                values (%s, current_date, %s,%s,%s,%s,%s,%s,%s,%s,%s)
                on conflict (property_id, run_on, url, strategy) do update set
                  performance = excluded.performance, lcp_ms = excluded.lcp_ms, cls = excluded.cls,
                  tbt_ms = excluded.tbt_ms, fcp_ms = excluded.fcp_ms,
                  speed_index_ms = excluded.speed_index_ms, error = excluded.error, fetched_at = now()""",
                (prop_id, url, strategy, r["performance"], r["lcp_ms"], r["cls"], r["tbt_ms"],
                 r["fcp_ms"], r["speed_index_ms"], r["error"]))
            rows += 1
            errors += r["error"] is not None
        print(f"   PageSpeed: {len(jobs) - errors}/{len(jobs)} tests ok")
        if errors == len(jobs):
            raise RuntimeError("Every PageSpeed test failed: " + _short(results[0]["error"] or "")
                               + (f" | {crux_error}" if crux_error else ""))
    return rows, crux_error


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--domain", help="Only this site, e.g. artonetranslations.com")
    ap.add_argument("--pages", type=int, default=8, help="Pages to test per site (default 8)")
    ap.add_argument("--no-psi", action="store_true", help="Skip PageSpeed lab tests")
    args = ap.parse_args()
    key = require("PAGESPEED_API_KEY")

    with db() as conn:
        q = ("select distinct on (domain) id, domain, gsc_site_url from properties where active")
        params: tuple = ()
        if args.domain:
            q += " and domain = %s"
            params = (args.domain,)
        sites = conn.execute(q + " order by domain, (gsc_site_url is not null) desc, created_at",
                             params).fetchall()
        for prop_id, domain, gsc_site_url in sites:
            started = datetime.now(timezone.utc)
            print(f"-> {domain}")
            try:
                rows, warning = ingest_site(conn, key, prop_id, domain, gsc_site_url, args.pages, not args.no_psi)
                # Partial success (PageSpeed saved, CrUX failed) is kept but logged as an error,
                # so the Schedule page flags it.
                status, err = ("error", warning) if warning else ("ok", None)
                conn.commit()
            except Exception as e:
                conn.rollback()
                rows, status, err = 0, "error", str(e)[:2000]
                print(f"   ERROR: {_short(err)}")
            conn.execute(
                "insert into ingest_runs (source, property_id, status, rows, days, error, started_at) "
                "values ('cwv', %s, %s, %s, %s, %s, %s)",
                (prop_id, status, rows, 0, err, started))
            conn.commit()


if __name__ == "__main__":
    main()
