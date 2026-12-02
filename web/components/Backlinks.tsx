import { Card } from "@/components/ui";
import type { BacklinkRow } from "@/lib/queries";
import { int, longDate, pathOf } from "@/lib/format";

type Data = {
  metrics: { provider: string; as_of: string; domain_authority: number | null; linking_root_domains: number | null; external_backlinks: number | null }[];
  recent: BacklinkRow[];
  counts: { total: number; spam: number; lost: number; new90: number; spam90: number };
} | null;

const PROVIDER: Record<string, string> = {
  ubersuggest: "Ubersuggest", spyglass: "SEO SpyGlass", moz: "Moz", bing: "Bing", gsc: "Search Console", ahrefs: "Ahrefs", manual: "Manual",
};

export default function Backlinks({ data }: { data: Data }) {
  if (!data) return null;
  const { metrics, recent, counts } = data;
  return (
    <>
      <h2>Backlinks</h2>
      {metrics.length === 0 && counts.total === 0 ? (
        <p className="muted small">No backlink data yet. The monthly backlink check on the Schedule page fills this.</p>
      ) : (
        <div className="grid-2">
          <Card title="Totals by source" hint="Each tool has its own index, so totals differ between sources. Compare a source with itself month to month.">
            <table>
              <thead><tr><th>Source</th><th>As of</th><th className="num">Authority</th><th className="num">Ref. domains</th><th className="num">Backlinks</th></tr></thead>
              <tbody>{metrics.map((m) => (
                <tr key={m.provider}>
                  <td>{PROVIDER[m.provider] ?? m.provider}</td><td>{longDate(m.as_of)}</td>
                  <td className="num">{m.domain_authority ?? "-"}</td>
                  <td className="num">{int(m.linking_root_domains)}</td>
                  <td className="num">{int(m.external_backlinks)}</td>
                </tr>))}</tbody>
            </table>
            <p className="card-hint">
              Stored sample: {int(counts.total)} links, {int(counts.spam)} with spam signals, {int(counts.lost)} marked lost.
              Policy: monitor only. Disavow only if there is a manual action or a ranking drop tied to the spam.
            </p>
          </Card>

          <Card title="New links, last 90 days" count={counts.new90} tone={counts.spam90 ? "serious" : "good"}
            hint={`${int(counts.spam90)} of ${int(counts.new90)} show spam signals: high spam score, link-farm directory, PBN page or spammy anchor text.`}>
            {recent.length === 0 ? <p className="empty">No new links found.</p> : (
              <div className="table-scroll tall x-scroll">
                <table>
                  <thead><tr><th>From</th><th>Anchor</th><th>To</th><th className="num">Rank</th><th>First seen</th><th></th></tr></thead>
                  <tbody>{recent.map((b) => (
                    <tr key={b.source_url + b.target_url} className={b.spam ? "row-suspect" : undefined}>
                      <td className="url"><a href={b.source_url} target="_blank" rel="noreferrer nofollow">{b.source_domain}</a>
                        {b.nofollow && <span className="cell-sub">nofollow</span>}</td>
                      <td className="small">{b.anchor_text ?? "-"}</td>
                      <td className="url small">{pathOf(b.target_url)}</td>
                      <td className="num">{b.source_domain_authority ?? "-"}</td>
                      <td>{longDate(b.first_seen)}</td>
                      <td className="small">{b.spam ? "Spam signals" : ""}</td>
                    </tr>))}</tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
