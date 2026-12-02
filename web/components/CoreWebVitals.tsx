import { Card } from "@/components/ui";
import type { CwvField, PsiAudit, PsiRow } from "@/lib/queries";
import { longDate, pathOf } from "@/lib/format";

type Data = { field: CwvField[]; lab: PsiRow[] } | null;

const FF_LABEL = { ALL: "All devices", PHONE: "Mobile", DESKTOP: "Desktop" } as const;
const RATING_LABEL: Record<string, string> = { good: "Good", "needs-improvement": "Needs work", poor: "Poor" };

const ms = (n: number | null) => (n == null ? "-" : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);
const cls = (n: number | null) => (n == null ? "-" : n.toFixed(2));
const score = (n: number | null) => (n == null ? "-" : String(Math.round(n * 100)));
const scoreTone = (n: number | null) => (n == null ? "" : n >= 0.9 ? "good" : n >= 0.5 ? "needs-improvement" : "poor");

function Metric({ value, rating }: { value: string; rating: string | null }) {
  return (
    <span className={`cwv ${rating ?? ""}`}>
      {value}
      {rating && <span className="sr"> ({RATING_LABEL[rating]})</span>}
    </span>
  );
}

function savings(a: PsiAudit) {
  const parts: string[] = [];
  if (a.ms) parts.push(a.ms >= 1000 ? `${(a.ms / 1000).toFixed(1)} s` : `${a.ms} ms`);
  if (a.kb) parts.push(`${a.kb} KB`);
  if (a.cls) parts.push(`CLS ${a.cls.toFixed(2)}`);
  return parts.join(" · ");
}

// Google's diagnosis for the mobile test: what to fix, biggest saving first.
function Diagnosis({ row }: { row: PsiRow }) {
  const audits = row.m_audits ?? [];
  if (!audits.length && !row.m_lcp_el && !row.m_cls_culprits?.length) return null;
  return (
    <details className="diag">
      <summary>Diagnosis ({audits.length} to fix)</summary>
      {audits.length > 0 && (
        <ul>
          {audits.map((a) => (
            <li key={a.id}>
              {a.title}
              {savings(a) && <span className="diag-save"> saves {savings(a)}</span>}
              {a.metrics.length > 0 && <span className="diag-metric"> ({a.metrics.join(", ")})</span>}
            </li>
          ))}
        </ul>
      )}
      {row.m_lcp_el && <p><strong>Largest element:</strong> <code>{row.m_lcp_el}</code></p>}
      {row.m_cls_culprits && row.m_cls_culprits.length > 0 && (
        <div><strong>Elements that shift:</strong>
          <ul>{row.m_cls_culprits.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
        </div>
      )}
    </details>
  );
}

export default function CoreWebVitals({ data }: { data: Data }) {
  return (
    <>
      <h2>Core Web Vitals</h2>
      {data === null ? (
        <p className="muted small">Apply <code>db/migrations/008_core_web_vitals.sql</code> to turn this on.</p>
      ) : data.field.length === 0 && data.lab.length === 0 ? (
        <p className="muted small">No data yet. Run <code>python -m workers.cwv_ingest</code>.</p>
      ) : (
        <div className="grid-2">
          <Card title="Real users (Chrome UX Report)"
            tone={data.field.some((f) => f.scope === "origin" && f.passes === false) ? "serious" : "good"}
            count={data.field.length || undefined}
            hint={data.field.length
              ? `75th percentile over the 28 days to ${longDate(data.field[0].as_of)}. Google's pass marks: LCP 2.5 s, INP 200 ms, CLS 0.1.`
              : "Not enough Chrome traffic for Google to report real-user data. Use the lab tests instead."}>
            {data.field.length > 0 && (
              <div className="x-scroll">
                <table>
                  <thead><tr><th>Scope</th><th>Device</th><th className="num">LCP</th><th className="num">INP</th><th className="num">CLS</th><th>Result</th></tr></thead>
                  <tbody>{data.field.map((f) => (
                    <tr key={f.scope + f.url + f.form_factor}>
                      <td className="url">{f.scope === "origin" ? "Whole site" : pathOf(f.url)}</td>
                      <td className="small">{FF_LABEL[f.form_factor]}</td>
                      <td className="num"><Metric value={ms(f.lcp_p75_ms)} rating={f.lcp_rating} /></td>
                      <td className="num"><Metric value={ms(f.inp_p75_ms)} rating={f.inp_rating} /></td>
                      <td className="num"><Metric value={cls(f.cls_p75)} rating={f.cls_rating} /></td>
                      <td className="small">{f.passes == null ? "Partial data" : f.passes ? "Passes" : "Fails"}</td>
                    </tr>))}</tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="Lab tests (PageSpeed Insights)" count={data.lab.length || undefined}
            tone={data.lab.some((r) => (r.m_perf ?? 1) < 0.5) ? "critical" : "info"}
            hint={data.lab.length
              ? `Lighthouse performance score out of 100, tested ${longDate(data.lab[0].run_on)}. Each page is tested 3 times and the middle result kept; the small range under each score shows the spread. Open Diagnosis for Google's list of fixes.`
              : "No lab tests yet."}>
            {data.lab.length > 0 && (
              <div className="x-scroll">
                <table>
                  <thead><tr><th>Page</th><th className="num">Mobile</th><th className="num">LCP</th><th className="num">TBT</th><th className="num">CLS</th><th className="num">Desktop</th></tr></thead>
                  <tbody>{data.lab.map((r) => (
                    <tr key={r.url}>
                      <td className="url">
                        <a href={r.url} target="_blank" rel="noreferrer">{pathOf(r.url)}</a>
                        {r.m_err && <span className="cell-sub err">Mobile test failed</span>}
                        <Diagnosis row={r} />
                      </td>
                      <td className="num">
                        <span className={`cwv ${scoreTone(r.m_perf)}`}>{score(r.m_perf)}</span>
                        {r.m_runs != null && r.m_runs > 1 && r.m_min != null && r.m_max != null && (
                          <span className="cell-sub" title={`Median of ${r.m_runs} runs`}>{score(r.m_min)}–{score(r.m_max)}</span>
                        )}
                      </td>
                      <td className="num">{ms(r.m_lcp)}</td>
                      <td className="num">{ms(r.m_tbt)}</td>
                      <td className="num">{cls(r.m_cls)}</td>
                      <td className="num"><span className={`cwv ${scoreTone(r.d_perf)}`}>{score(r.d_perf)}</span></td>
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
