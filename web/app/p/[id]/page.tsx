import Link from "next/link";
import { notFound } from "next/navigation";
import { viewer } from "@/lib/viewer";
import LineChart from "@/components/LineChart";
import { Card, Kpi, RangeTabs, Severity } from "@/components/ui";
import CoreWebVitals from "@/components/CoreWebVitals";
import Leads from "@/components/Leads";
import Backlinks from "@/components/Backlinks";
import Bing from "@/components/Bing";
import WorkLog from "@/components/WorkLog";
import PageChanges from "@/components/PageChanges";
import {
  backlinks, bing, contentAudit, coreWebVitals, crawlSummary, leads, pageChecks, workLog, ga4Organic, getSite, gscKpis, gscSeries, opportunities, topPages, topQueries, type Range,
} from "@/lib/queries";
import { ISSUE_LABELS, SEVERITY_RANK, compact, int, longDate, pathOf, pct, pos } from "@/lib/format";

export const dynamic = "force-dynamic";

const RANGES: Range[] = ["28d", "90d", "16m"];
const RANGE_LABEL: Record<Range, string> = { "28d": "last 28 days", "90d": "last 90 days", "16m": "last 16 months" };

export default async function SitePage({
  params, searchParams,
}: { params: Promise<{ id: string }>; searchParams: Promise<{ range?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const range: Range = RANGES.includes(sp.range as Range) ? (sp.range as Range) : "28d";
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const v = await viewer();
  const site = await getSite(id);
  // A client login sees only its own sites; anything else looks like it does not exist.
  if (!site || (!v.admin && site.client_id !== v.clientId)) notFound();
  const isClient = !v.admin;
  const end = site.gsc_end;

  const [kpis, series, queries, pages, opp, crawl, ga4, audit, cwv, leadData, links, work, pchecks, bingData] = await Promise.all([
    gscKpis(id, end),
    gscSeries(id, end, range),
    topQueries(id, end, range),
    topPages(id, end, range),
    opportunities(id),
    crawlSummary(id),
    site.ga4_property_id ? ga4Organic(id, site.ga4_end, range) : Promise.resolve(null),
    contentAudit(id),
    coreWebVitals(id),
    site.ga4_property_id ? leads(id, site.ga4_end) : Promise.resolve(null),
    backlinks(id),
    workLog(id),
    pageChecks(id),
    bing(id),
  ]);
  const weekly = range === "16m";
  const crawlTrend = crawl
    ? [...crawl.trend].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.current_count - a.current_count)
    : [];
  const highCount = crawlTrend.filter((t) => t.severity === "high").reduce((s, t) => s + t.current_count, 0);
  const newCount = crawl?.changes.find((c) => c.change === "new")?.n ?? 0;
  const fixedCount = crawl?.changes.find((c) => c.change === "fixed")?.n ?? 0;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb">{isClient ? site.client : <><Link href="/">Clients</Link> / {site.client ?? "Unassigned"}</>}</div>
          <h1>{site.domain}</h1>
          <div className="meta">
            Search Console data through {longDate(end)}
            {site.ga4_property_id ? ` · GA4 through ${longDate(site.ga4_end)}` : " · GA4 not linked"}
            {crawl ? ` · Last crawl ${longDate(crawl.latest.finished_at)}` : " · Not crawled yet"}
            {!isClient && <>{" · "}<Link href={`/schedule?site=${id}`}>Schedule</Link></>}
          </div>
        </div>
        <RangeTabs base={`/p/${id}`} range={range} />
      </div>

      <div className="kpis">
        <Kpi label="Clicks (28 days)" value={int(kpis.cur.clicks)} cur={kpis.cur.clicks} prev={kpis.prev.clicks} />
        <Kpi label="Impressions (28 days)" value={compact(kpis.cur.impressions)} cur={kpis.cur.impressions} prev={kpis.prev.impressions} />
        <Kpi label="CTR (28 days)" value={pct(kpis.cur.ctr, 2)} cur={kpis.cur.ctr} prev={kpis.prev.ctr} />
        <Kpi label="Avg position (28 days)" value={pos(kpis.cur.position)} cur={kpis.cur.position} prev={kpis.prev.position} invert />
        {ga4 ? (
          <Kpi label="Organic sessions (GA4, 28 days)" value={int(ga4.cur)} cur={ga4.cur} prev={ga4.prev} />
        ) : (
          <Kpi label="Organic sessions (GA4)" value="-" note="GA4 not linked for this site" />
        )}
        <Kpi
          label="High-severity crawl issues"
          value={crawl ? String(highCount) : "-"}
          note={!crawl ? "Run workers.sf_crawl" : crawl.runs > 1 ? `${newCount} new · ${fixedCount} fixed since last crawl` : "First crawl. Changes show after the next one."}
        />
      </div>

      <h2>Search performance, {RANGE_LABEL[range]}{weekly ? " (weekly)" : ""}</h2>
      <div className="grid-2">
        <LineChart title="Clicks" label="clicks" weekly={weekly} points={series.map((r) => ({ x: r.x, y: r.clicks }))} />
        <LineChart title="Impressions" label="impressions" weekly={weekly} points={series.map((r) => ({ x: r.x, y: r.impressions }))} />
      </div>
      {ga4 && (
        <div style={{ marginTop: 16 }}>
          <LineChart title="Organic sessions (GA4)" label="sessions" weekly={weekly} points={ga4.series.map((r) => ({ x: r.x, y: r.sessions }))} />
        </div>
      )}

      <Leads data={leadData} clientView={isClient} />

      <h2>Opportunities, last 28 days</h2>
      <div className="grid-2">
        <Card title="Striking distance keywords" count={opp.striking.length} tone="info"
          hint="Average position 4 to 20 with 50+ impressions. A content or internal-link push can move these onto page one.">
          {opp.striking.length === 0 ? <p className="muted small">Nothing qualifies yet.</p> : (
            <table>
              <thead><tr><th>Query</th><th className="num">Impr.</th><th className="num">Pos.</th></tr></thead>
              <tbody>{opp.striking.map((r) => (
                <tr key={r.query + r.page}>
                  <td>{r.query}<span className="cell-sub url">{pathOf(r.page)}</span></td>
                  <td className="num">{int(r.impressions)}</td><td className="num">{pos(r.avg_position)}</td>
                </tr>))}</tbody>
            </table>)}
        </Card>

        <Card title="Low click-through pages" count={opp.lowCtr.length} tone="serious"
          hint="Ranking in the top 10 but under 2% CTR. Rewrite the title and meta description first.">
          {opp.lowCtr.length === 0 ? <p className="muted small">Nothing qualifies yet.</p> : (
            <table>
              <thead><tr><th>Page</th><th className="num">Impr.</th><th className="num">CTR</th><th className="num">Pos.</th></tr></thead>
              <tbody>{opp.lowCtr.map((r) => (
                <tr key={r.page}>
                  <td className="url">{pathOf(r.page)}</td><td className="num">{int(r.impressions)}</td>
                  <td className="num">{pct(r.ctr, 2)}</td><td className="num">{pos(r.avg_position)}</td>
                </tr>))}</tbody>
            </table>)}
        </Card>

        <Card title="Keyword cannibalization" count={opp.cannibal.length} tone="serious"
          hint="Two or more of your pages each take 10%+ of impressions for one query. Consolidate or differentiate them.">
          {opp.cannibal.length === 0 ? <p className="muted small">No competing pages found.</p> : (
            <table>
              <thead><tr><th>Query</th><th className="num">Pages</th><th className="num">Impr.</th></tr></thead>
              <tbody>{opp.cannibal.map((r) => (
                <tr key={r.query}>
                  <td>{r.query}{r.pages.slice(0, 3).map((p) => <span key={p} className="cell-sub url">{pathOf(p)}</span>)}</td>
                  <td className="num">{r.competing_pages}</td><td className="num">{int(r.impressions)}</td>
                </tr>))}</tbody>
            </table>)}
        </Card>

        <Card title="Technical issues by type" count={crawl?.latest.issues} tone={highCount ? "critical" : "good"}
          hint={crawl ? `${int(crawl.latest.urls)} URLs crawled on ${longDate(crawl.latest.finished_at)}. Change is against the previous crawl.` : "No crawl yet. Run python -m workers.sf_crawl."}>
          {crawl && (
            <table>
              <thead><tr><th>Issue</th><th>Severity</th><th className="num">Now</th><th className="num">Before</th></tr></thead>
              <tbody>{crawlTrend.map((t) => (
                <tr key={t.issue}>
                  <td>{ISSUE_LABELS[t.issue] ?? t.issue}</td><td><Severity level={t.severity} /></td>
                  <td className="num">{t.current_count}</td><td className="num">{t.previous_count || "-"}</td>
                </tr>))}</tbody>
            </table>)}
        </Card>
      </div>

      {crawl && crawl.priority.length > 0 && (
        <>
          <h2>Fix list, most severe first, then by search impressions</h2>
          <Card title="Pages to fix">
            <div className="table-scroll tall">
              <table>
                <thead><tr><th>Page</th><th>Issue</th><th>Severity</th><th className="num">Impr. 28d</th><th className="num">Clicks 28d</th></tr></thead>
                <tbody>{crawl.priority.map((r) => (
                  <tr key={r.url + r.issue}>
                    <td className="url"><a href={r.url} target="_blank" rel="noreferrer">{pathOf(r.url)}</a></td>
                    <td>{ISSUE_LABELS[r.issue] ?? r.issue}{r.detail && <span className="cell-sub">{r.detail}</span>}</td>
                    <td><Severity level={r.severity} /></td>
                    <td className="num">{int(r.impressions_28d)}</td><td className="num">{int(r.clicks_28d)}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          </Card>
        </>
      )}

      <PageChanges data={pchecks} />

      <CoreWebVitals data={cwv} />

      <Backlinks data={links} />

      <Bing data={bingData} />

      <h2>Content audit, last 12 months</h2>
      {audit === null ? (
        <p className="muted small">Run <code>db/migrations/005_content_audit.sql</code> in the Supabase SQL Editor to turn this on.</p>
      ) : audit.length === 0 ? (
        <p className="muted small">No pages with 50+ impressions in the last 12 months.</p>
      ) : (
        <Card title={`Pages with 50+ impressions (${audit.length})`}>
          <div className="table-scroll tall">
            <table>
              <thead><tr>
                <th>Page</th><th>Status</th><th className="num">Clicks</th><th className="num">Impr.</th><th className="num">Pos.</th>
                <th className="num">Impr. 90d</th><th className="num">Prior 90d</th><th>Last seen</th>
                <th className="num">Overlap pages</th><th className="num">Inlinks</th>
              </tr></thead>
              <tbody>{audit.map((r) => (
                <tr key={r.page}>
                  <td className="url"><a href={r.page} target="_blank" rel="noreferrer">{pathOf(r.page)}</a>
                    {r.redirect_url && <span className="cell-sub">to {pathOf(r.redirect_url)}</span>}</td>
                  <td>{r.status}</td>
                  <td className="num">{int(r.clicks_12m)}</td><td className="num">{int(r.impressions_12m)}</td>
                  <td className="num">{pos(r.position_12m)}</td>
                  <td className="num">{int(r.impressions_90d)}</td><td className="num">{int(r.impressions_prev_90d)}</td>
                  <td>{r.last_seen ?? "-"}</td>
                  <td className="num">{r.overlapping_pages ? `${r.overlapping_pages} (${r.shared_queries} queries)` : "-"}</td>
                  <td className="num">{r.unique_inlinks ?? "-"}</td>
                </tr>))}</tbody>
            </table>
          </div>
          <p className="muted small">Status: Redirected, Error and Not indexable come from the latest crawl. Dropped: no impressions in 30 days. Decaying: last 90 days under half the 90 before. Growing: up 25% or more. Pages missing from the crawl show no inlinks.</p>
        </Card>
      )}

      <WorkLog propertyId={id} data={work} clientView={isClient} />

      <h2>Top content, {RANGE_LABEL[range]}</h2>
      <div className="grid-2">
        <Card title="Top queries">
          <div className="x-scroll"><table>
            <thead><tr><th>Query</th><th className="num">Clicks</th><th className="num">Impr.</th><th className="num">CTR</th><th className="num">Pos.</th></tr></thead>
            <tbody>{queries.map((r) => (
              <tr key={r.query}>
                <td>{r.query}</td><td className="num">{int(r.clicks)}</td><td className="num">{int(r.impressions)}</td>
                <td className="num">{pct(r.ctr)}</td><td className="num">{pos(r.position)}</td>
              </tr>))}</tbody>
          </table></div>
        </Card>
        <Card title="Top pages">
          <div className="x-scroll"><table>
            <thead><tr><th>Page</th><th className="num">Clicks</th><th className="num">Impr.</th><th className="num">CTR</th><th className="num">Pos.</th></tr></thead>
            <tbody>{pages.map((r) => (
              <tr key={r.page}>
                <td className="url">{pathOf(r.page)}</td><td className="num">{int(r.clicks)}</td><td className="num">{int(r.impressions)}</td>
                <td className="num">{pct(r.ctr)}</td><td className="num">{pos(r.position)}</td>
              </tr>))}</tbody>
          </table></div>
        </Card>
      </div>
      <p className="muted small" style={{ marginTop: 16 }}>
        Query tables exclude anonymized queries, so they sum to less than the totals above. Search Console data lags 2 to 3 days.
      </p>
    </>
  );
}
