"""Screaming Frog crawl worker (SEO Spider 24.x, paid licence, macOS).

Runs a headless crawl per site, loads the Internal:All export, and derives issues.

Crawl all active sites:        python -m workers.sf_crawl
Crawl one site:                python -m workers.sf_crawl --domain artonetranslations.com
Load an export you already ran by hand (no crawl):
                               python -m workers.sf_crawl --domain artonetranslations.com --load-csv path/to/internal_all.csv

Optional per-site crawl settings: save a config in the SF app (File > Configuration >
Save As) to configs/<domain>.seospiderconfig and it is used automatically.
"""
import argparse
import csv
import os
import subprocess
import sys
import tempfile
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

from .common.config import ROOT, db

SF_CLI = os.getenv(
    "SF_CLI",
    "/Applications/Screaming Frog SEO Spider.app/Contents/MacOS/ScreamingFrogSEOSpiderLauncher",
)
CONFIG_DIR = ROOT / "configs"
CRAWL_TIMEOUT = 3 * 60 * 60  # 3 hours

# Thresholds
TITLE_MAX, TITLE_MIN = 60, 30
DESC_MAX, DESC_MIN = 155, 70
THIN_WORDS = 200
DEEP_CRAWL = 4
SLOW_SECONDS = 1.5


# CSV parsing ----------------------------------------------------------------

def col(row: dict, *names: str) -> str:
    for n in names:
        if n in row and row[n] is not None:
            return row[n].strip()
    return ""


def num(value: str, cast=int):
    try:
        return cast(float(value.replace(",", ""))) if value not in ("", None) else None
    except ValueError:
        return None


def read_internal_all(path: Path) -> list[dict]:
    with open(path, newline="", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        if "Address" not in (reader.fieldnames or []):
            raise ValueError(f"{path.name} has no 'Address' column; is it the Internal:All export?")
        pages = []
        for r in reader:
            h1_count = sum(1 for k, v in r.items() if k and k.startswith("H1-") and not k.endswith("Length") and v)
            pages.append({
                "url": col(r, "Address"),
                "content_type": col(r, "Content Type"),
                "status_code": num(col(r, "Status Code")),
                "indexability": col(r, "Indexability"),
                "indexability_status": col(r, "Indexability Status"),
                "title": col(r, "Title 1"),
                "title_length": num(col(r, "Title 1 Length")),
                "meta_description": col(r, "Meta Description 1"),
                "meta_description_length": num(col(r, "Meta Description 1 Length")),
                "h1": col(r, "H1-1"),
                "h1_count": h1_count,
                "canonical": col(r, "Canonical Link Element 1"),
                "meta_robots": col(r, "Meta Robots 1"),
                "word_count": num(col(r, "Word Count")),
                "crawl_depth": num(col(r, "Crawl Depth")),
                "unique_inlinks": num(col(r, "Unique Inlinks")),
                "response_time": num(col(r, "Response Time"), float),
                "redirect_url": col(r, "Redirect URL"),
            })
        return pages


# Issue rules ----------------------------------------------------------------

def derive_issues(pages: list[dict]) -> list[tuple[str, str, str, str]]:
    """Returns (url, issue, severity, detail)."""
    out = []
    html = [p for p in pages if "html" in (p["content_type"] or "").lower()]
    ok_indexable = [p for p in html if p["status_code"] == 200 and p["indexability"] == "Indexable"]

    for p in pages:
        sc, url = p["status_code"], p["url"]
        if sc is None:
            continue
        if 400 <= sc < 500:
            out.append((url, "status_4xx", "high", f"{sc}"))
        elif sc >= 500:
            out.append((url, "status_5xx", "high", f"{sc}"))
        elif sc in (301, 302, 303, 307, 308):
            out.append((url, "internal_redirect", "low", f"{sc} -> {p['redirect_url']}"))
        elif sc == 0 and "robots" in (p["indexability_status"] or "").lower():
            out.append((url, "blocked_by_robots", "low", p["indexability_status"]))
        elif sc == 0:
            out.append((url, "no_response", "high", p["indexability_status"] or "no response"))

    for p in html:
        if p["status_code"] == 200 and p["indexability"] == "Non-Indexable":
            out.append((p["url"], "non_indexable_200", "medium", p["indexability_status"]))

    for p in ok_indexable:
        url = p["url"]
        if not p["title"]:
            out.append((url, "title_missing", "high", None))
        elif (p["title_length"] or 0) > TITLE_MAX:
            out.append((url, "title_too_long", "low", f"{p['title_length']} chars"))
        elif (p["title_length"] or 0) < TITLE_MIN:
            out.append((url, "title_too_short", "low", f"{p['title_length']} chars"))

        if not p["meta_description"]:
            out.append((url, "meta_description_missing", "medium", None))
        elif (p["meta_description_length"] or 0) > DESC_MAX:
            out.append((url, "meta_description_too_long", "low", f"{p['meta_description_length']} chars"))
        elif (p["meta_description_length"] or 0) < DESC_MIN:
            out.append((url, "meta_description_too_short", "low", f"{p['meta_description_length']} chars"))

        if not p["h1"]:
            out.append((url, "h1_missing", "medium", None))
        elif p["h1_count"] > 1:
            out.append((url, "h1_multiple", "low", f"{p['h1_count']} H1s"))

        if p["word_count"] is not None and p["word_count"] < THIN_WORDS:
            out.append((url, "thin_content", "medium", f"{p['word_count']} words"))
        if p["crawl_depth"] is not None and p["crawl_depth"] >= DEEP_CRAWL:
            out.append((url, "deep_page", "low", f"depth {p['crawl_depth']}"))
        if p["unique_inlinks"] is not None and p["unique_inlinks"] <= 1:
            out.append((url, "weak_internal_links", "medium", f"{p['unique_inlinks']} unique inlinks"))
        if p["response_time"] is not None and p["response_time"] > SLOW_SECONDS:
            out.append((url, "slow_response", "low", f"{p['response_time']:.2f}s"))

    for field, issue in (("title", "title_duplicate"), ("meta_description", "meta_description_duplicate"),
                         ("h1", "h1_duplicate")):
        groups = defaultdict(list)
        for p in ok_indexable:
            if p[field]:
                groups[p[field].lower()].append(p["url"])
        for urls in groups.values():
            if len(urls) > 1:
                for u in urls:
                    out.append((u, issue, "medium" if field != "h1" else "low", f"shared by {len(urls)} pages"))
    return out


# Crawl ----------------------------------------------------------------------

def sf_version() -> str | None:
    try:
        res = subprocess.run([SF_CLI, "--version"], capture_output=True, text=True, timeout=60)
        return (res.stdout or res.stderr).strip().splitlines()[-1][:100] or None
    except Exception:
        return None


def run_crawl(start_url: str, domain: str, out_dir: Path) -> Path:
    if not Path(SF_CLI).exists():
        raise SystemExit(f"Screaming Frog CLI not found at:\n  {SF_CLI}\nSet SF_CLI in .env if it lives elsewhere.")
    cmd = [SF_CLI, "--crawl", start_url, "--headless", "--output-folder", str(out_dir),
           "--overwrite", "--export-tabs", "Internal:All"]
    cfg = CONFIG_DIR / f"{domain}.seospiderconfig"
    if cfg.exists():
        cmd += ["--config", str(cfg)]
        print(f"   using config {cfg.name}")
    print(f"   crawling {start_url} (headless; this can take a while)")
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=CRAWL_TIMEOUT)
    csv_path = out_dir / "internal_all.csv"
    if not csv_path.exists():
        tail = "\n".join((res.stdout + res.stderr).strip().splitlines()[-15:])
        raise RuntimeError(f"Crawl produced no internal_all.csv (exit {res.returncode}).\n{tail}")
    return csv_path


# Load -----------------------------------------------------------------------

PAGE_COLS = ["url", "content_type", "status_code", "indexability", "indexability_status", "title",
             "title_length", "meta_description", "meta_description_length", "h1", "h1_count",
             "canonical", "meta_robots", "word_count", "crawl_depth", "unique_inlinks",
             "response_time", "redirect_url"]


def load(conn, prop_id, run_id: int, pages: list[dict]) -> tuple[int, int]:
    issues = derive_issues(pages)
    with conn.cursor() as cur:
        cur.executemany(
            f"insert into crawl_pages (run_id, {', '.join(PAGE_COLS)}) "
            f"values (%s, {', '.join(['%s'] * len(PAGE_COLS))}) on conflict do nothing",
            [(run_id, *(p[c] for c in PAGE_COLS)) for p in pages if p["url"]],
        )
        cur.executemany(
            "insert into crawl_issues (run_id, property_id, url, issue, severity, detail) "
            "values (%s, %s, %s, %s, %s, %s) on conflict do nothing",
            [(run_id, prop_id, *i) for i in issues],
        )
    return len(pages), len(issues)


def start_url_for(domain: str, gsc_site_url: str | None) -> str:
    if gsc_site_url and gsc_site_url.startswith("http"):
        return gsc_site_url
    return f"https://{domain}/"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--domain", help="Only this site, e.g. artonetranslations.com")
    ap.add_argument("--load-csv", help="Load an existing Internal:All CSV instead of crawling")
    args = ap.parse_args()
    if args.load_csv and not args.domain:
        raise SystemExit("--load-csv needs --domain")

    with db() as conn:
        q = "select distinct on (domain) id, domain, gsc_site_url from properties where active"
        params: tuple = ()
        if args.domain:
            q += " and domain = %s"
            params = (args.domain,)
        props = conn.execute(q + " order by domain, (gsc_site_url like 'http%%') desc", params).fetchall()
        if not props:
            raise SystemExit("No matching active sites.")

        version = None if args.load_csv else sf_version()
        for prop_id, domain, gsc_url in props:
            start_url = start_url_for(domain, gsc_url)
            print(f"-> {domain}")
            run_id = conn.execute(
                "insert into crawl_runs (property_id, start_url, sf_version) values (%s, %s, %s) returning id",
                (prop_id, start_url, version)).fetchone()[0]
            conn.commit()
            try:
                if args.load_csv:
                    csv_path = Path(args.load_csv).expanduser()
                else:
                    out_dir = Path(tempfile.mkdtemp(prefix=f"sf-{domain}-"))
                    csv_path = run_crawl(start_url, domain, out_dir)
                urls, issues = load(conn, prop_id, run_id, read_internal_all(csv_path))
                conn.execute("update crawl_runs set status='ok', urls=%s, issues=%s, finished_at=now() "
                             "where id=%s", (urls, issues, run_id))
                conn.commit()
                print(f"   done: {urls:,} URLs, {issues:,} issues (run {run_id})")
            except Exception as e:
                conn.rollback()
                conn.execute("update crawl_runs set status='error', error=%s, finished_at=now() where id=%s",
                             (str(e)[:2000], run_id))
                conn.commit()
                print(f"   ERROR: {e}", file=sys.stderr)


if __name__ == "__main__":
    main()
