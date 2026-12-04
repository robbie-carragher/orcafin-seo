import LineChart from "@/components/LineChart";
import { Card, Kpi } from "@/components/ui";
import type { BingData } from "@/lib/queries";
import { int, longDate, pathOf, pct, pos } from "@/lib/format";

export default function Bing({ data }: { data: BingData | null }) {
  if (!data) return null;
  const { totals: t, series, queries, ai } = data;
  return (
    <>
      <h2>Bing</h2>
      <p className="muted small">
        Search data from the Bing Webmaster API{t.end ? ` through ${longDate(t.end)}` : ""}, pulled daily.
        Copilot citations come from the AI Performance report, loaded monthly
        {ai.period ? ` (latest: ${longDate(ai.period.start)} to ${longDate(ai.period.end)})` : ""}.
      </p>

      <div className="kpis">
        <Kpi label="Bing clicks, 28 days" value={int(t.clicks)} cur={t.clicks} prev={t.prev_clicks} />
        <Kpi label="Bing impressions, 28 days" value={int(t.impressions)} cur={t.impressions} prev={t.prev_impressions} />
        <Kpi label="Copilot citations" value={int(ai.total)} note={ai.period ? "Latest loaded period" : "Not loaded yet"} />
        <Kpi label="Pages cited by Copilot" value={int(ai.pages.length)} />
      </div>

      <div className="grid-2">
        <LineChart title="Bing impressions, last 90 days" label="impressions" points={series.map((r) => ({ x: r.x, y: r.impressions }))} />
        <LineChart title="Copilot citations per day" label="citations" points={ai.series.map((r) => ({ x: r.x, y: r.citations }))} />
      </div>

      <div className="grid-2" style={{ marginTop: 16 }}>
        <Card title="Pages cited in AI answers" count={ai.pages.length}
          hint="Microsoft Copilot and partners. Citations count each time a page is used as a source.">
          {ai.pages.length === 0 ? <p className="empty">No AI Performance data loaded.</p> : (
            <div className="table-scroll">
              <table>
                <thead><tr><th>Page</th><th className="num">Citations</th></tr></thead>
                <tbody>{ai.pages.map((r) => (
                  <tr key={r.page}><td className="url"><a href={r.page} target="_blank" rel="noreferrer">{pathOf(r.page)}</a></td>
                    <td className="num">{int(r.citations)}</td></tr>))}</tbody>
              </table>
            </div>
          )}
          {ai.grounding.length > 0 && (
            <>
              <p className="card-hint">Grounding queries (Bing shows a sample):</p>
              <table>
                <thead><tr><th>Query</th><th>Intent</th><th className="num">Citations</th><th className="num">Share</th></tr></thead>
                <tbody>{ai.grounding.map((g) => (
                  <tr key={g.query}><td>{g.query}<span className="cell-sub">{g.topic}</span></td><td className="small">{g.intent ?? "-"}</td>
                    <td className="num">{int(g.citations)}</td>
                    <td className="num">{g.citation_share == null ? "-" : pct(g.citation_share / 100)}</td></tr>))}</tbody>
              </table>
            </>
          )}
        </Card>

        <Card title="Top Bing queries, last 4 weeks" count={queries.length} hint="Bing reports queries in weekly buckets.">
          {queries.length === 0 ? <p className="empty">No query data yet.</p> : (
            <div className="table-scroll">
              <table>
                <thead><tr><th>Query</th><th className="num">Clicks</th><th className="num">Impr.</th><th className="num">Pos.</th></tr></thead>
                <tbody>{queries.map((r) => (
                  <tr key={r.query}><td>{r.query}</td><td className="num">{int(r.clicks)}</td>
                    <td className="num">{int(r.impressions)}</td><td className="num">{pos(r.position)}</td></tr>))}</tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
