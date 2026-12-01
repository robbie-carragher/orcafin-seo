"""GA4 ingestion.

Step 1, once:   python -m workers.ga4_ingest --discover
    Lists every GA4 property your Google account can see, reads each one's web
    stream URL, and links it to the matching site in `properties` automatically.

Step 2, daily:  python -m workers.ga4_ingest
    First run per site backfills 16 months. Later runs re-pull the last 3 days
    (GA4 keeps processing recent data) and add anything new.

Stores landing page x channel x day: sessions, engaged sessions, key events.
`conversions` column holds GA4 key events (Google renamed conversions in 2024).
"""
import argparse
from datetime import date, datetime, timedelta, timezone
from urllib.parse import urlparse

from googleapiclient.discovery import build

from .common.config import db
from .common.google_client import load_credentials

HISTORY_DAYS = 16 * 30 - 5
REPULL_DAYS = 3
CHUNK_DAYS = 30
PAGE_SIZE = 100_000


def bare_domain(url_or_domain: str) -> str:
    s = url_or_domain.removeprefix("sc-domain:")
    if "://" in s:
        s = urlparse(s).netloc
    return s.lower().strip("/").removeprefix("www.")


# Discovery ------------------------------------------------------------------

def discover(creds) -> None:
    admin = build("analyticsadmin", "v1beta", credentials=creds, cache_discovery=False)
    found = []  # (property_id, display_name, domain)
    req = admin.accountSummaries().list(pageSize=200)
    while req is not None:
        resp = req.execute()
        for acct in resp.get("accountSummaries", []):
            for ps in acct.get("propertySummaries", []):
                pid = ps["property"].split("/")[1]
                streams = admin.properties().dataStreams().list(parent=ps["property"]).execute()
                uris = [s["webStreamData"]["defaultUri"] for s in streams.get("dataStreams", [])
                        if s.get("webStreamData", {}).get("defaultUri")]
                for uri in uris or [""]:
                    found.append((pid, ps.get("displayName", ""), bare_domain(uri) if uri else ""))
        req = admin.accountSummaries().list_next(req, resp)

    if not found:
        print("No GA4 properties visible to this Google account.")
        return

    with db() as conn:
        sites = conn.execute(
            "select id, domain, ga4_property_id from properties where active").fetchall()
        linked = 0
        print(f"{'GA4 property':<14} {'Name':<32} {'Web stream domain':<30} Linked to")
        for pid, name, dom in found:
            match = next((s for s in sites if dom and bare_domain(s[1]) == dom), None)
            target = "-"
            if match:
                if match[2] in (None, pid):
                    conn.execute("update properties set ga4_property_id = %s where id = %s",
                                 (pid, match[0]))
                    linked += match[2] is None
                    sites = [(s[0], s[1], pid) if s[0] == match[0] else s for s in sites]
                    target = match[1]
                else:
                    target = f"{match[1]} (already linked to {match[2]}, unchanged)"
            print(f"{pid:<14} {name[:31]:<32} {dom[:29]:<30} {target}")
        conn.commit()
    print(f"\n{linked} newly linked. Link any others by hand:\n"
          "  update properties set ga4_property_id = '123456789' where domain = 'example.com';")


# Ingestion ------------------------------------------------------------------

def fetch_range(data_api, ga4_id: str, start: date, end: date) -> list[tuple]:
    rows, offset = [], 0
    while True:
        body = {
            "dateRanges": [{"startDate": start.isoformat(), "endDate": end.isoformat()}],
            "dimensions": [{"name": "date"}, {"name": "landingPage"},
                           {"name": "sessionDefaultChannelGroup"}],
            "metrics": [{"name": "sessions"}, {"name": "engagedSessions"},
                        {"name": "keyEvents"}],
            "limit": PAGE_SIZE,
            "offset": offset,
            "keepEmptyRows": False,
        }
        resp = data_api.properties().runReport(
            property=f"properties/{ga4_id}", body=body).execute(num_retries=3)
        for r in resp.get("rows", []):
            d, page, channel = (v["value"] for v in r["dimensionValues"])
            sessions, engaged, key_events = (v["value"] for v in r["metricValues"])
            rows.append((datetime.strptime(d, "%Y%m%d").date(), page or "(not set)",
                         channel or "(not set)", int(sessions), int(engaged), float(key_events)))
        offset += PAGE_SIZE
        if offset >= int(resp.get("rowCount", 0)):
            return rows


def upsert(conn, prop_id, rows: list[tuple]) -> int:
    if not rows:
        return 0
    with conn.cursor() as cur:
        cur.executemany(
            """
            insert into ga4_daily (property_id, date, landing_page, channel,
                                   sessions, engaged_sessions, conversions)
            values (%s, %s, %s, %s, %s, %s, %s)
            on conflict (property_id, date, landing_page, channel) do update set
              sessions = excluded.sessions, engaged_sessions = excluded.engaged_sessions,
              conversions = excluded.conversions, fetched_at = now()
            """,
            [(prop_id, *r) for r in rows],
        )
    return len(rows)


def ingest_property(data_api, conn, prop_id, ga4_id: str) -> tuple[int, int]:
    today = datetime.now(timezone.utc).date()
    end = today - timedelta(days=1)
    earliest = today - timedelta(days=HISTORY_DAYS)
    first, last = conn.execute(
        "select min(date), max(date) from ga4_daily where property_id = %s", (prop_id,)
    ).fetchone()
    if last is None or first > earliest + timedelta(days=2):
        start = earliest
    else:
        start = max(earliest, last - timedelta(days=REPULL_DAYS - 1))

    total, chunk_start = 0, start
    while chunk_start <= end:
        chunk_end = min(end, chunk_start + timedelta(days=CHUNK_DAYS - 1))
        total += upsert(conn, prop_id, fetch_range(data_api, ga4_id, chunk_start, chunk_end))
        conn.commit()
        print(f"    through {chunk_end} ({total:,} rows)")
        chunk_start = chunk_end + timedelta(days=1)
    ev = ingest_events(data_api, conn, prop_id, ga4_id, earliest, end)
    print(f"    enquiry events: {ev:,} rows")
    return total, (end - start).days + 1


# Enquiry events ---------------------------------------------------------------
# generate_lead, phone_click, email_click are the enquiry signals. cta_click and
# form_submit_attempt are kept only so the report can show they are NOT counted.
EVENTS = ["generate_lead", "phone_click", "email_click", "form_submit_attempt", "cta_click"]


def fetch_events(data_api, ga4_id: str, start: date, end: date) -> list[tuple]:
    rows, offset = [], 0
    while True:
        body = {
            "dateRanges": [{"startDate": start.isoformat(), "endDate": end.isoformat()}],
            "dimensions": [{"name": "date"}, {"name": "eventName"}, {"name": "landingPage"}],
            "metrics": [{"name": "eventCount"}],
            "dimensionFilter": {"filter": {"fieldName": "eventName",
                                           "inListFilter": {"values": EVENTS}}},
            "limit": PAGE_SIZE,
            "offset": offset,
        }
        resp = data_api.properties().runReport(
            property=f"properties/{ga4_id}", body=body).execute(num_retries=3)
        for r in resp.get("rows", []):
            d, name, page = (v["value"] for v in r["dimensionValues"])
            rows.append((datetime.strptime(d, "%Y%m%d").date(), name, page or "(not set)",
                         int(r["metricValues"][0]["value"])))
        offset += PAGE_SIZE
        if offset >= int(resp.get("rowCount", 0)):
            return rows


def ingest_events(data_api, conn, prop_id, ga4_id: str, earliest: date, end: date) -> int:
    last = conn.execute(
        "select max(date) from ga4_events_daily where property_id = %s", (prop_id,)
    ).fetchone()[0]
    if last is None:
        start = earliest
    else:
        start = max(earliest, last - timedelta(days=REPULL_DAYS - 1))
    total, chunk_start = 0, start
    while chunk_start <= end:
        chunk_end = min(end, chunk_start + timedelta(days=CHUNK_DAYS * 3 - 1))
        rows = fetch_events(data_api, ga4_id, chunk_start, chunk_end)
        if rows:
            with conn.cursor() as cur:
                cur.executemany(
                    "insert into ga4_events_daily (property_id, date, event_name, landing_page, event_count) "
                    "values (%s, %s, %s, %s, %s) on conflict (property_id, date, event_name, landing_page) "
                    "do update set event_count = excluded.event_count, fetched_at = now()",
                    [(prop_id, *r) for r in rows])
        conn.commit()
        total += len(rows)
        chunk_start = chunk_end + timedelta(days=1)
    return total


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--discover", action="store_true", help="Find and link GA4 properties")
    ap.add_argument("--domain", help="Only this site, e.g. artonetranslations.com")
    args = ap.parse_args()

    creds = load_credentials()
    if args.discover:
        discover(creds)
        return

    data_api = build("analyticsdata", "v1beta", credentials=creds, cache_discovery=False)
    with db() as conn:
        q = ("select id, domain, ga4_property_id from properties "
             "where active and ga4_property_id is not null")
        params: tuple = ()
        if args.domain:
            q += " and domain = %s"
            params = (args.domain,)
        props = conn.execute(q + " order by domain", params).fetchall()
        if not props:
            raise SystemExit("No sites with a GA4 property linked. Run with --discover first.")

        for prop_id, domain, ga4_id in props:
            started = datetime.now(timezone.utc)
            print(f"-> {domain} (GA4 {ga4_id})")
            try:
                rows, days = ingest_property(data_api, conn, prop_id, ga4_id)
                status, err = "ok", None
                print(f"   done: {days} days, {rows:,} rows")
            except Exception as e:
                conn.rollback()
                rows, days, status, err = 0, 0, "error", str(e)[:2000]
                print(f"   ERROR: {err}")
            conn.execute(
                "insert into ingest_runs (source, property_id, status, rows, days, error, started_at) "
                "values ('ga4', %s, %s, %s, %s, %s, %s)",
                (prop_id, status, rows, days, err, started),
            )
            conn.commit()


if __name__ == "__main__":
    main()
