"""Daily page checker: fetches each site's key pages and flags what changed since yesterday.

Daily:   python -m workers.page_check
Options: --domain artonetranslations.com   only one site
         --pages 25                         automatic pages per site (default 25)
         --url https://…                     check one page only (testing; nothing saved)

Pages checked per site: every page added by hand to page_watch, plus (automatically) the home
page, the pages in service_pages and the pages with the most Search Console clicks in the last
28 days. Same main host only.

Per page it records: status code, redirects, final URL, title, meta description, first H1 and
H1 count, canonical, robots (meta + X-Robots-Tag), visible word count and response time. Then it
compares with the page's previous check and writes each difference to page_changes:
  high    status code, redirect target, noindex added or removed, canonical, page unreachable
  medium  title, H1, other robots changes
  low     meta description, H1 count, word count up or down 20%+ (50+ words)

Polite by design: reads robots.txt, sends its own user agent, one request at a time with a pause.
"""
import argparse
import hashlib
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
from datetime import datetime, timezone
from html.parser import HTMLParser

from psycopg.types.json import Json

from .common.config import db
from .cwv_ingest import origin_of, pick_pages

UA = "OrcafinSEO-PageCheck/1.0 (+https://orcafinweb.com; daily check of key pages)"
DELAY_S = 1.5
MAX_BYTES = 3_000_000
MAX_HOPS = 10
SKIP_TAGS = {"script", "style", "noscript", "template", "svg", "iframe"}


# Parsing ------------------------------------------------------------------------

class PageParser(HTMLParser):
    """Pulls the SEO fields out of one HTML page."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title: str | None = None
        self.meta_description: str | None = None
        self.robots: list[str] = []
        self.canonical: str | None = None
        self.h1s: list[str] = []
        self.text: list[str] = []
        self._skip = 0
        self._in_title = False
        self._title: list[str] = []
        self._h1_depth = 0
        self._h1: list[str] = []

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v or "") for k, v in attrs}
        if tag in SKIP_TAGS:
            self._skip += 1
        elif tag == "title" and self._skip == 0 and self.title is None:
            self._in_title = True
        elif tag == "meta":
            name = (a.get("name") or a.get("property") or "").lower()
            if name == "description" and self.meta_description is None:
                self.meta_description = a.get("content", "").strip()
            elif name in ("robots", "googlebot"):
                self.robots.append(a.get("content", "").strip().lower())
        elif tag == "link" and "canonical" in a.get("rel", "").lower().split() and self.canonical is None:
            self.canonical = a.get("href", "").strip()
        elif tag == "h1" and self._skip == 0:
            self._h1_depth += 1
            self._h1 = []
        elif tag == "br" and self._h1_depth:
            self._h1.append(" ")  # <br> inside a heading reads as a space

    def handle_endtag(self, tag):
        if tag in SKIP_TAGS and self._skip:
            self._skip -= 1
        elif tag == "title" and self._in_title:
            self._in_title = False
            self.title = " ".join("".join(self._title).split())
        elif tag == "h1" and self._h1_depth:
            self._h1_depth -= 1
            self.h1s.append(" ".join("".join(self._h1).split()))

    def handle_data(self, data):
        if self._skip:
            return
        if self._in_title:
            self._title.append(data)
            return
        if self._h1_depth:
            self._h1.append(data)
        self.text.append(data)


def parse_html(html: str) -> dict:
    p = PageParser()
    p.feed(html)
    p.close()
    words = " ".join(p.text).split()
    return {
        "title": p.title,
        "meta_description": p.meta_description,
        "h1": p.h1s[0] if p.h1s else None,
        "h1_count": len(p.h1s),
        "canonical": p.canonical,
        "meta_robots": ", ".join(r for r in p.robots if r) or None,
        "word_count": len(words),
        "content_hash": hashlib.sha256(" ".join(words).encode()).hexdigest()[:32],
    }


# Fetching -----------------------------------------------------------------------

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None  # follow redirects ourselves so every hop is recorded


_opener = urllib.request.build_opener(_NoRedirect)


def _get(url: str, timeout: int = 30):
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        "Accept-Language": "en-CA,en;q=0.8"})
    try:
        r = _opener.open(req, timeout=timeout)
        return r.status, r.headers, r.read(MAX_BYTES)
    except urllib.error.HTTPError as e:
        body = b"" if 300 <= e.code < 400 else e.read(MAX_BYTES)
        return e.code, e.headers, body


def fetch(url: str) -> dict:
    hops, cur, t0 = [], url, time.monotonic()
    for _ in range(MAX_HOPS):
        status, headers, body = _get(cur)
        loc = headers.get("Location") if headers else None
        if 300 <= status < 400 and loc:
            hops.append({"url": cur, "status": status})
            cur = urllib.parse.urljoin(cur, loc)
            continue
        ctype = (headers.get("Content-Type") or "") if headers else ""
        charset = (headers.get_content_charset() if headers else None) or "utf-8"
        out = {"status_code": status, "final_url": cur, "redirects": hops or None,
               "x_robots": (headers.get("X-Robots-Tag") or "").lower() or None if headers else None,
               "response_ms": round((time.monotonic() - t0) * 1000), "error": None}
        if "html" in ctype.lower() or body.lstrip()[:15].lower().startswith((b"<!doctype", b"<html")):
            out.update(parse_html(body.decode(charset, errors="replace")))
        return out
    raise RuntimeError(f"More than {MAX_HOPS} redirects")


class Robots:
    """robots.txt per host, fetched with our own user agent. 4xx = no rules; unreachable = allow."""

    def __init__(self):
        self._cache: dict[str, urllib.robotparser.RobotFileParser | None] = {}

    def allowed(self, url: str) -> bool:
        u = urllib.parse.urlparse(url)
        host = f"{u.scheme}://{u.netloc}"
        if host not in self._cache:
            rp = None
            try:
                status, _, body = _get(host + "/robots.txt", timeout=15)
                if status == 200:
                    rp = urllib.robotparser.RobotFileParser()
                    rp.parse(body.decode("utf-8", errors="replace").splitlines())
            except Exception:
                rp = None
            self._cache[host] = rp
        rp = self._cache[host]
        return True if rp is None else rp.can_fetch(UA, url) and rp.can_fetch("*", url)


# Comparing ----------------------------------------------------------------------

def _norm(u: str | None) -> str | None:
    return u.rstrip("/").lower() if u else u


def compare(old: dict, new: dict) -> list[tuple[str, str | None, str | None, str]]:
    """(field, old, new, severity) for each difference that matters."""
    out = []
    if bool(old.get("error")) != bool(new.get("error")):
        out.append(("fetch", old.get("error") or "ok", new.get("error") or "ok", "high"))
    if old.get("error") or new.get("error"):
        return out

    def diff(field, sev, a=None, b=None, norm=lambda v: v):
        a = old.get(field) if a is None else a
        b = new.get(field) if b is None else b
        if norm(a) != norm(b):
            out.append((field, None if a is None else str(a), None if b is None else str(b), sev))

    diff("status_code", "high")
    if _norm(old.get("final_url")) != _norm(new.get("final_url")):
        out.append(("final_url", old.get("final_url"), new.get("final_url"), "high"))
    ro, rn = old.get("robots") or "", new.get("robots") or ""
    if ro != rn:
        out.append(("robots", ro or None, rn or None, "high" if ("noindex" in ro) != ("noindex" in rn) else "medium"))
    diff("canonical", "high", norm=_norm)
    diff("title", "medium")
    diff("h1", "medium")
    diff("meta_description", "low")
    diff("h1_count", "low")
    wo, wn = old.get("word_count") or 0, new.get("word_count") or 0
    if abs(wn - wo) >= 50 and abs(wn - wo) >= 0.2 * max(wo, 1):
        out.append(("word_count", str(wo), str(wn), "low"))
    return out


# Running ------------------------------------------------------------------------

FIELDS = ["status_code", "final_url", "redirects", "title", "meta_description", "h1", "h1_count",
          "canonical", "robots", "word_count", "content_hash", "response_ms", "error"]


def check_url(robots: Robots, url: str) -> dict:
    if not robots.allowed(url):
        return {"error": "Blocked by robots.txt for this checker"}
    try:
        r = fetch(url)
    except Exception as e:
        return {"error": str(e)[:500]}
    robots_val = ", ".join(x for x in (r.pop("meta_robots", None), r.pop("x_robots", None)) if x) or None
    return {**r, "robots": robots_val}


def watch_list(conn, prop_id, origin: str, n_auto: int) -> list[str]:
    auto = pick_pages(conn, prop_id, origin, n_auto)
    for u in auto:
        conn.execute("""insert into page_watch (property_id, url, source) values (%s, %s, 'auto')
                        on conflict (property_id, url) do update set active = true
                        where page_watch.source = 'auto'""", (prop_id, u))
    # Automatic pages that dropped out of the top list stop being checked; manual ones stay.
    conn.execute("""update page_watch set active = false
                    where property_id = %s and source = 'auto' and not (url = any(%s))""", (prop_id, auto))
    rows = conn.execute("select url from page_watch where property_id = %s and active order by source, url",
                        (prop_id,)).fetchall()
    return [r[0] for r in rows]


def check_site(conn, robots: Robots, prop_id, domain, gsc_site_url, n_auto) -> tuple[int, int]:
    origin = origin_of(domain, gsc_site_url)
    urls = watch_list(conn, prop_id, origin, n_auto)
    changes = 0
    for i, url in enumerate(urls):
        if i:
            time.sleep(DELAY_S)
        rec = check_url(robots, url)
        prev = conn.execute(f"""select {', '.join(FIELDS)} from page_checks
                                where property_id = %s and url = %s and checked_on < current_date
                                order by checked_on desc limit 1""", (prop_id, url)).fetchone()
        conn.execute(f"""
            insert into page_checks (property_id, url, {', '.join(FIELDS)})
            values (%s, %s, {', '.join(['%s'] * len(FIELDS))})
            on conflict (property_id, url, checked_on) do update set checked_at = now(),
              {', '.join(f'{f} = excluded.{f}' for f in FIELDS)}""",
            (prop_id, url, *[Json(rec.get(f)) if f == "redirects" and rec.get(f) else rec.get(f)
                             for f in FIELDS]))
        # A rerun on the same day replaces that day's changes for the page.
        conn.execute("delete from page_changes where property_id = %s and url = %s and detected_on = current_date",
                     (prop_id, url))
        if prev:
            old = dict(zip(FIELDS, prev))
            for field, a, b, sev in compare(old, rec):
                conn.execute("""insert into page_changes (property_id, url, field, old_value, new_value, severity)
                                values (%s, %s, %s, %s, %s, %s)""", (prop_id, url, field, a, b, sev))
                changes += 1
                print(f"   {sev.upper():6} {url}  {field}: {a!r} -> {b!r}"[:300])
        if rec.get("error"):
            print(f"   ERROR {url}: {rec['error']}")
    return len(urls), changes


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--domain", help="Only this site, e.g. artonetranslations.com")
    ap.add_argument("--pages", type=int, default=25, help="Automatic pages per site (default 25)")
    ap.add_argument("--url", help="Check one URL and print the result (nothing is saved)")
    args = ap.parse_args()
    robots = Robots()

    if args.url:
        print(json.dumps(check_url(robots, args.url), indent=1))
        return

    with db() as conn:
        q = "select distinct on (domain) id, domain, gsc_site_url from properties where active"
        params: tuple = ()
        if args.domain:
            q += " and domain = %s"
            params = (args.domain,)
        sites = conn.execute(q + " order by domain, (gsc_site_url is not null) desc, created_at", params).fetchall()
        for prop_id, domain, gsc_site_url in sites:
            started = datetime.now(timezone.utc)
            print(f"-> {domain}")
            try:
                pages, changes = check_site(conn, robots, prop_id, domain, gsc_site_url, args.pages)
                conn.commit()
                status, err = "ok", None
                print(f"   done: {pages} pages checked, {changes} changes")
            except Exception as e:
                conn.rollback()
                pages, status, err = 0, "error", str(e)[:2000]
                print(f"   ERROR: {err}")
            conn.execute(
                "insert into ingest_runs (source, property_id, status, rows, days, error, started_at) "
                "values ('pagecheck', %s, %s, %s, 1, %s, %s)", (prop_id, status, pages, err, started))
            conn.commit()


if __name__ == "__main__":
    main()
