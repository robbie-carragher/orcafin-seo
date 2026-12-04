import { Card } from "@/components/ui";
import type { PageChange } from "@/lib/queries";
import { longDate, pathOf } from "@/lib/format";

type Data = {
  summary: { pages: number; last_checked: string | null; errors: number; not_ok: number; noindex: number } | undefined;
  changes: PageChange[];
  problems: { url: string; status_code: number | null; error: string | null; robots: string | null }[];
} | null;

const FIELD: Record<string, string> = {
  fetch: "Reachable", status_code: "Status code", final_url: "Redirects to", robots: "Robots",
  canonical: "Canonical", title: "Title", h1: "H1", meta_description: "Meta description",
  h1_count: "Number of H1s", word_count: "Word count",
};

function since(iso: string | null) {
  if (!iso) return "never";
  const h = Math.round((Date.now() - new Date(iso).getTime()) / 3_600_000);
  return h < 1 ? "under an hour ago" : h < 48 ? `${h} hours ago` : `${Math.round(h / 24)} days ago`;
}

const show = (v: string | null) => (v == null || v === "" ? <span className="muted">(none)</span> : v.length > 140 ? `${v.slice(0, 140)}…` : v);

export default function PageChanges({ data }: { data: Data }) {
  if (!data) return null;
  const { summary, changes, problems } = data;
  if (!summary || !summary.pages) {
    return (
      <>
        <h2>Key page monitoring</h2>
        <p className="muted small">No checks yet. The daily page checker fills this.</p>
      </>
    );
  }
  const high = changes.filter((c) => c.severity === "high").length;
  return (
    <>
      <h2>Key page monitoring, last 30 days</h2>
      <div className="grid-2">
        <Card title="Changes detected" count={changes.length} tone={high ? "critical" : changes.length ? "serious" : "good"}
          hint={`${summary.pages} key pages checked daily · last check ${since(summary.last_checked)}. High: status, redirect, noindex, canonical. Medium: title, H1.`}>
          {changes.length === 0 ? <p className="empty">No changes on the key pages.</p> : (
            <div className="table-scroll tall x-scroll">
              <table>
                <thead><tr><th>Date</th><th>Page</th><th>What changed</th><th>Before</th><th>After</th></tr></thead>
                <tbody>{changes.map((c, i) => (
                  <tr key={`${c.url}-${c.field}-${c.detected_on}-${i}`}>
                    <td>{longDate(c.detected_on)}</td>
                    <td className="url"><a href={c.url} target="_blank" rel="noreferrer">{pathOf(c.url)}</a></td>
                    <td><span className={`sev ${c.severity}`}><span aria-hidden>{c.severity === "high" ? "●" : c.severity === "medium" ? "◆" : "○"}</span> {FIELD[c.field] ?? c.field}</span></td>
                    <td className="small">{show(c.old_value)}</td>
                    <td className="small">{show(c.new_value)}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Key pages with a problem now" count={problems.length} tone={problems.length ? "critical" : "good"}
          hint="Unreachable, not returning 200, or set to noindex as of the latest check.">
          {problems.length === 0 ? <p className="empty">All key pages load and are indexable.</p> : (
            <table>
              <thead><tr><th>Page</th><th>Problem</th></tr></thead>
              <tbody>{problems.map((p) => (
                <tr key={p.url}>
                  <td className="url"><a href={p.url} target="_blank" rel="noreferrer">{pathOf(p.url)}</a></td>
                  <td className="small">{p.error ? `Unreachable: ${p.error}` : p.status_code !== 200 ? `Status ${p.status_code}` : "Set to noindex"}</td>
                </tr>))}</tbody>
            </table>
          )}
        </Card>
      </div>
    </>
  );
}
