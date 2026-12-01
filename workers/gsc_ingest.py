"""Search Console ingestion.

First run per property: backfills the full 16 months GSC keeps.
Later runs: picks up from the last stored day and re-pulls the trailing days,
because GSC revises recent data for 2 to 3 days.

Run all active properties:      python -m workers.gsc_ingest
Run one property:               python -m workers.gsc_ingest --site sc-domain:artonetranslations.com
Limit backfill while testing:   python -m workers.gsc_ingest --site ... --days 7
"""
import argparse
import time
from datetime import date, datetime, timedelta, timezone

from googleapiclient.errors import HttpError

from .common.config import db
from .common.google_client import load_credentials, search_console

ROW_LIMIT = 25_000            # API maximum per request
HISTORY_DAYS = 16 * 30 - 5    # stay just inside GSC's 16-month window
LAG_DAYS = 2                  # newest day worth requesting
REPULL_DAYS = 3               # trailing days re-fetched every run

# (table, dimensions, columns written)
GRAINS = [
    ("gsc_site_daily",  ["device", "country"],          ["device", "country"]),
    ("gsc_page_daily",  ["page", "device", "country"],  ["page", "device", "country"]),
    ("gsc_query_daily", ["query", "page", "device"],    ["query", "page", "device"]),
    # Page totals with no split: complete page clicks/impressions (see migration 005).
    ("gsc_page_totals_daily", ["page"],                 ["page"]),
]
PAGE_TOTALS = GRAINS[-1]


def fetch_day(svc, site_url: str, day: date, dimensions: list[str]) -> list[dict]:
    rows, start_row = [], 0
    while True:
        body = {
            "startDate": day.isoformat(),
            "endDate": day.isoformat(),
            "dimensions": dimensions,
            "type": "web",
            "dataState": "all",       # include fresh data; re-pull window corrects it
            "aggregationType": "auto",
            "rowLimit": ROW_LIMIT,
            "startRow": start_row,
        }
        for attempt in range(5):
            try:
                resp = svc.searchanalytics().query(siteUrl=site_url, body=body).execute(num_retries=3)
                break
            except HttpError as e:
                if e.resp.status in (429, 500, 503) and attempt < 4:
                    time.sleep(2 ** attempt * 5)
                    continue
                raise
        batch = resp.get("rows", [])
        rows.extend(batch)
        if len(batch) < ROW_LIMIT:
            return rows
        start_row += ROW_LIMIT


def upsert(conn, table: str, cols: list[str], property_id, day: date, rows: list[dict]) -> int:
    if not rows:
        return 0
    all_cols = ["property_id", "date", *cols, "clicks", "impressions", "ctr", "position"]
    key_cols = ["property_id", "date", *cols]
    sql = (
        f"insert into {table} ({', '.join(all_cols)}) values ({', '.join(['%s'] * len(all_cols))}) "
        f"on conflict ({', '.join(key_cols)}) do update set "
        "clicks = excluded.clicks, impressions = excluded.impressions, "
        "ctr = excluded.ctr, position = excluded.position, fetched_at = now()"
    )
    values = [
        (property_id, day, *r["keys"], int(r["clicks"]), int(r["impressions"]), r["ctr"], r["position"])
        for r in rows
    ]
    with conn.cursor() as cur:
        cur.executemany(sql, values)
    return len(values)


def ingest_property(svc, conn, prop_id, site_url: str, backfilled_through: date | None,
                    max_days: int | None) -> tuple[int, int]:
    today = datetime.now(timezone.utc).date()
    end = today - timedelta(days=LAG_DAYS)
    earliest = today - timedelta(days=HISTORY_DAYS)
    first_stored = conn.execute(
        "select min(date) from gsc_site_daily where property_id = %s", (prop_id,)
    ).fetchone()[0]
    history_gap = first_stored is not None and first_stored > earliest + timedelta(days=2)
    if backfilled_through and max_days is None and history_gap:
        start = earliest   # a --days test run left older history unpulled; fill it now
    elif backfilled_through:
        start = max(earliest, backfilled_through - timedelta(days=REPULL_DAYS - 1))
    else:
        start = earliest if max_days is None else end - timedelta(days=max_days - 1)

    total_rows, days = 0, 0
    day = start
    while day <= end:
        day_rows = 0
        for table, dims, cols in GRAINS:
            day_rows += upsert(conn, table, cols, prop_id, day, fetch_day(svc, site_url, day, dims))
        conn.execute("update properties set gsc_backfilled_through = %s where id = %s", (day, prop_id))
        conn.commit()   # commit per day so an interrupted backfill resumes cleanly
        total_rows += day_rows
        days += 1
        if days % 30 == 0:
            print(f"    {site_url}: through {day} ({total_rows:,} rows)")
        day += timedelta(days=1)
    return total_rows, days


def backfill_page_totals(svc, conn, prop_id, site_url: str) -> tuple[int, int]:
    """One-time fill of gsc_page_totals_daily for days already stored in the other tables.
    Resumes where it stopped: skips days that already have page totals."""
    today = datetime.now(timezone.utc).date()
    end = today - timedelta(days=LAG_DAYS)
    day = today - timedelta(days=HISTORY_DAYS)
    done = {r[0] for r in conn.execute(
        "select distinct date from gsc_page_totals_daily where property_id = %s", (prop_id,))}
    table, dims, cols = PAGE_TOTALS
    total_rows, days = 0, 0
    while day <= end:
        if day not in done:
            total_rows += upsert(conn, table, cols, prop_id, day, fetch_day(svc, site_url, day, dims))
            conn.commit()
            days += 1
            if days % 30 == 0:
                print(f"    {site_url}: page totals through {day} ({total_rows:,} rows)")
        day += timedelta(days=1)
    return total_rows, days


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--site", help="Only this gsc_site_url")
    ap.add_argument("--days", type=int, help="First-run backfill length (testing)")
    ap.add_argument("--backfill-pages", action="store_true",
                    help="One-time: fill gsc_page_totals_daily for the full 16 months")
    args = ap.parse_args()

    svc = search_console(load_credentials())

    with db() as conn:
        q = ("select id, gsc_site_url, gsc_backfilled_through from properties "
             "where active and gsc_site_url is not null")
        params: tuple = ()
        if args.site:
            q += " and gsc_site_url = %s"
            params = (args.site,)
        props = conn.execute(q + " order by domain", params).fetchall()
        if not props:
            raise SystemExit("No matching active properties. Run workers.auth_google first.")

        for prop_id, site_url, through in props:
            started = datetime.now(timezone.utc)
            print(f"-> {site_url} (stored through {through or 'nothing yet'})")
            try:
                if args.backfill_pages:
                    rows, days = backfill_page_totals(svc, conn, prop_id, site_url)
                else:
                    rows, days = ingest_property(svc, conn, prop_id, site_url, through, args.days)
                status, err = "ok", None
                print(f"   done: {days} days, {rows:,} rows")
            except Exception as e:  # log and continue with the next property
                conn.rollback()
                rows, days, status, err = 0, 0, "error", str(e)[:2000]
                print(f"   ERROR: {err}")
            conn.execute(
                "insert into ingest_runs (source, property_id, status, rows, days, error, started_at) "
                "values ('gsc', %s, %s, %s, %s, %s, %s)",
                (prop_id, status, rows, days, err, started),
            )
            conn.commit()


if __name__ == "__main__":
    main()
