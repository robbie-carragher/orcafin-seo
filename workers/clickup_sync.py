"""ClickUp sync: turns the dashboard's to-dos into ClickUp tasks, and ClickUp completions back into
"done" on the Schedule page.

Daily (after the pulls):  python -m workers.clickup_sync
Options: --dry-run   print what would be created or closed, change nothing

Needs CLICKUP_API_TOKEN (ClickUp > Settings > Apps > API Token, starts with pk_) and
properties.clickup_list_id set for each site that should get tasks.
Optional CLICKUP_ASSIGNEE (numeric ClickUp user id) so Reclaim picks the tasks up.

What becomes a task (each only once, tracked in task_sync):
  - a manual or assisted job that is due, overdue or never run   (due on its due date, or today)
  - an automatic job that failed or is overdue                    (due today, urgent)
  - a high or medium change found by the daily page checker       (due today)
When a task for a manual job is completed in ClickUp, the job is logged as done (job_runs),
so the Schedule page moves to the next due date and next period's task is made then. A job
marked done on the dashboard (or a failed job that recovers) completes its ClickUp task.
"""
import argparse
import json
import os
import urllib.error
import urllib.request
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from .common.config import db, require

API = "https://api.clickup.com/api/v2"
TZ = ZoneInfo("America/Vancouver")
DASHBOARD = os.getenv("DASHBOARD_URL", "https://orcafin-seo.vercel.app")
# Minutes per task, so calendar tools (Reclaim) can block time for it.
ESTIMATE = {"backlinks": 30, "spyglass": 20, "manual_actions": 10, "month_end": 120}
DEFAULT_ESTIMATE = 20
FIELD = {"fetch": "became unreachable / reachable again", "status_code": "status code changed",
         "final_url": "redirect target changed", "robots": "robots/noindex changed",
         "canonical": "canonical changed", "title": "title changed", "h1": "H1 changed"}


def api(method: str, path: str, token: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(API + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None)
    req.add_header("Authorization", token)
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"ClickUp {method} {path}: HTTP {e.code} {e.read().decode(errors='replace')[:300]}") from None


def due_ms(d: date) -> int:
    # 9 AM Pacific on the due day: lands on that day in every calendar.
    return int(datetime.combine(d, time(9, 0), TZ).timestamp() * 1000)


def todos(conn, prop_id, today: date) -> list[dict]:
    out = []
    jobs = conn.execute("""
        select id, slug, task, lane, state, next_due, notes, last_note from v_job_status
        where property_id = %s""", (prop_id,)).fetchall()
    for jid, slug, task, lane, state, next_due, notes, last_note in jobs:
        nd = next_due.astimezone(TZ).date() if next_due else None
        if lane in ("manual", "assisted") and state in ("due", "overdue", "never"):
            due = nd if nd and nd >= today else today
            out.append({"key": f"job:{jid}:{nd or 'first'}", "name": task, "due": due, "priority": 3,
                        "minutes": ESTIMATE.get(slug, DEFAULT_ESTIMATE), "job_id": jid,
                        "desc": f"{notes or ''}\n\nWhen it's done, mark this task complete: the Schedule page updates on the next sync."})
        elif lane.startswith("auto") and state in ("failed", "overdue"):
            out.append({"key": f"jobfail:{jid}:{today}", "name": f"Fix: {task} is {state}", "due": today,
                        "priority": 1, "minutes": 20,
                        "desc": f"Automatic job '{task}' is {state}.\n\nLast message: {last_note or 'none'}\n\nCheck the GitHub Actions run or the Mac cron log."})
    changes = conn.execute("""
        select id, url, field, old_value, new_value, severity from page_changes
        where property_id = %s and severity in ('high','medium') and detected_on >= %s""",
        (prop_id, today - timedelta(days=2))).fetchall()
    for cid, url, field, old, new, sev in changes:
        path = url.split("://", 1)[-1].split("/", 1)[-1]
        out.append({"key": f"pagechange:{cid}", "name": f"Check /{path}: {FIELD.get(field, field)}",
                    "due": today, "priority": 2 if sev == "high" else 3, "minutes": 15,
                    "desc": f"Page: {url}\nField: {field}\nBefore: {old}\nAfter: {new}\n\nIf the change was intended, just complete this task."})
    return out


def sync_site(conn, token, assignee, prop_id, domain, list_id, today, dry) -> tuple[int, int]:
    created = closed = 0
    # 1. Completions in ClickUp -> done here.
    open_rows = conn.execute("""select id, source_key, clickup_task_id from task_sync
                                where property_id = %s and closed_at is null""", (prop_id,)).fetchall()
    for sid, key, tid in open_rows:
        try:
            t = api("GET", f"/task/{tid}", token)
        except RuntimeError as e:
            if "HTTP 404" in str(e) or "ITEM_015" in str(e):  # deleted in ClickUp
                if not dry:
                    conn.execute("update task_sync set closed_at = now() where id = %s", (sid,))
                continue
            raise
        if (t.get("status") or {}).get("type") in ("closed", "done"):
            closed += 1
            print(f"   completed in ClickUp: {t.get('name')}")
            if not dry:
                conn.execute("update task_sync set closed_at = now() where id = %s", (sid,))
                if key.startswith("job:"):
                    job_id = int(key.split(":")[1])
                    # job_runs is the fallback record for every manual or assisted job.
                    conn.execute("""insert into job_runs (job_id, status, note)
                                    select id, 'ok', 'Completed in ClickUp' from jobs
                                    where id = %s and lane in ('manual','assisted')""", (job_id,))
    # 2. Done on the dashboard (or by an automatic run) -> complete the ClickUp task.
    done_rows = conn.execute("""
        select t.id, t.clickup_task_id, t.name from task_sync t
        join v_job_status j on t.source_key like 'job:' || j.id || ':%%' or t.source_key like 'jobfail:' || j.id || ':%%'
        where t.property_id = %s and t.closed_at is null and j.state = 'ok'""", (prop_id,)).fetchall()
    for sid, tid, name in done_rows:
        print(f"   done on the dashboard, completing in ClickUp: {name}")
        closed += 1
        if not dry:
            api("PUT", f"/task/{tid}", token, {"status": "complete"})
            conn.execute("update task_sync set closed_at = now() where id = %s", (sid,))

    # 3. New to-dos -> ClickUp.
    known = {r[0] for r in conn.execute("select source_key from task_sync where property_id = %s", (prop_id,)).fetchall()}
    for t in todos(conn, prop_id, today):
        if t["key"] in known:
            continue
        name = f"[{domain}] {t['name']}"[:250]
        body = {"name": name, "markdown_description": f"{t['desc']}\n\nDashboard: {DASHBOARD}/p/{prop_id}",
                "due_date": due_ms(t["due"]), "due_date_time": False, "priority": t["priority"],
                "time_estimate": t["minutes"] * 60_000, "tags": ["orcafin-seo"], "status": "to do"}
        if assignee:
            body["assignees"] = [int(assignee)]
        print(f"   new task (due {t['due']}): {name}")
        created += 1
        if dry:
            continue
        res = api("POST", f"/list/{list_id}/task", token, body)
        conn.execute("""insert into task_sync (property_id, source_key, clickup_task_id, name, due_on)
                        values (%s, %s, %s, %s, %s)""", (prop_id, t["key"], res["id"], name, t["due"]))
        conn.commit()  # keep each created task recorded even if a later one fails
    return created, closed


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true", help="Print what would happen, change nothing")
    args = ap.parse_args()
    token = require("CLICKUP_API_TOKEN")
    assignee = os.getenv("CLICKUP_ASSIGNEE")
    today = datetime.now(TZ).date()

    with db() as conn:
        sites = conn.execute("""select distinct on (domain) id, domain, clickup_list_id from properties
                                where active and clickup_list_id is not null
                                order by domain, (gsc_site_url is not null) desc, created_at""").fetchall()
        if not sites:
            print("No site has a ClickUp list (properties.clickup_list_id). Nothing to do.")
        for prop_id, domain, list_id in sites:
            started = datetime.now(timezone.utc)
            print(f"-> {domain} (ClickUp list {list_id}){' DRY RUN' if args.dry_run else ''}")
            try:
                created, closed = sync_site(conn, token, assignee, prop_id, domain, list_id, today, args.dry_run)
                conn.commit()
                status, err = "ok", None
                print(f"   done: {created} created, {closed} completed")
            except Exception as e:
                conn.rollback()
                created, status, err = 0, "error", str(e)[:2000]
                print(f"   ERROR: {err}")
            if not args.dry_run:
                conn.execute(
                    "insert into ingest_runs (source, property_id, status, rows, days, error, started_at) "
                    "values ('clickup', %s, %s, %s, 1, %s, %s)", (prop_id, status, created, err, started))
                conn.commit()


if __name__ == "__main__":
    main()
