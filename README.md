# Orcafin SEO

In-house SEO platform for Orcafin Web Solutions clients.
Step 1 delivers: database schema, Google sign-in, and a Search Console ingestion worker
that backfills 16 months per property and keeps itself current daily.

```
db/migrations/001_init.sql   schema + opportunity views
workers/auth_google.py       one-time Google sign-in, registers every GSC property
workers/gsc_ingest.py        backfill + daily incremental pull
workers/genkey.py            makes the token encryption key
```

## 1. Google Cloud (about 20 minutes)

1. console.cloud.google.com > New project > `orcafin-seo`.
2. APIs & Services > Library. Enable:
   - Google Search Console API
   - Google Analytics Data API
   - Google Analytics Admin API
   - PageSpeed Insights API
3. APIs & Services > OAuth consent screen
   - User type: External. App name: Orcafin SEO. Support email: yours.
   - Scopes: leave empty (the script requests them).
   - Test users: add orcafinweb@gmail.com, plus any other Google account that holds client GSC access.
   - Leave it in **Testing**. Testing mode refresh tokens expire after 7 days, so once
     everything works, click **Publish app**. An unverified app used only by you is fine;
     you click through the "unverified" warning once.
4. Credentials > Create credentials > OAuth client ID > **Desktop app**. Copy the client ID and secret.
5. Credentials > Create credentials > API key. Restrict it to PageSpeed Insights API. Save for step 6 of the build.

## 2. Supabase (about 10 minutes)

1. supabase.com > New project > `orcafin-seo`, region **Canada (Central)**.
2. SQL Editor > paste `db/migrations/001_init.sql` > Run.
3. Project Settings > Database > Connection string > **Session pooler**. Copy it into `DATABASE_URL`.

## 3. Local setup

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
python -m workers.genkey        # paste output into TOKEN_ENCRYPTION_KEY
# fill DATABASE_URL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
```

## 4. Sign in and register properties

```bash
python -m workers.auth_google
```

A browser window opens. Approve read-only access. The script prints every Search Console
property the account can see and stores them in `properties`.

Link each property to a client (Supabase SQL Editor):

```sql
insert into clients (name, slug) values ('Art One Translations', 'art-one');

update properties
set client_id = (select id from clients where slug = 'art-one')
where gsc_site_url = 'sc-domain:artonetranslations.com';   -- use the exact URL the script printed

-- Turn off properties you do not want to pull:
update properties set active = false where client_id is null;
```

## 5. Pull data

Test with one week first:

```bash
python -m workers.gsc_ingest --site sc-domain:artonetranslations.com --days 7
```

Then run the full backfill (all active properties, 16 months each; large sites take a while,
and it resumes where it stopped if interrupted):

```bash
python -m workers.gsc_ingest
```

Check results:

```sql
select * from ingest_runs order by id desc limit 10;
select * from v_striking_distance order by impressions desc limit 50;
select * from v_low_ctr_pages     order by impressions desc limit 50;
select * from v_cannibalization   order by impressions desc limit 50;
```

## 6. Schedule it daily

macOS / Linux cron (runs 6:15 each morning):

```
15 6 * * * cd /path/to/orcafin-seo && .venv/bin/python -m workers.gsc_ingest >> logs/gsc.log 2>&1
```

Moves to a hosted worker (Railway or Fly.io) when the dashboard ships.

## Data notes

- Three tables, three grains. Site totals come from `gsc_site_daily` only. Query-level rows
  exclude anonymized queries, so summing `gsc_query_daily` undercounts clicks by design.
- The last 3 days are re-fetched every run because Google revises recent data.
- `gsc_query_daily` omits country to keep volume manageable. Add it later if a client needs it.
- The GSC Generative AI report (AI Overviews / AI Mode) is UI export only. `gsc_genai_import`
  holds it once the CSV importer is built. Those impressions already sit inside regular GSC
  totals, so report them as a share, never added on top.

## Next steps

| Step | Deliverable |
|---|---|
| 4 | GA4 worker (`ga4_daily`), joined to GSC by landing page |
| 5 | Dashboard v1: per-client trend, top queries/pages, the three opportunity views |
| 6 | Ahrefs weekly pull (DR, referring domains, broken backlinks) into `api_raw` |
| 7 | Screaming Frog headless weekly crawl, CSVs into `crawl_issues` |
