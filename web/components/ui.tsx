import Link from "next/link";
import { change, pct } from "@/lib/format";
import type { Range } from "@/lib/queries";

export function Kpi({
  label, value, cur, prev, invert = false, note,
}: { label: string; value: string; cur?: number | null; prev?: number | null; invert?: boolean; note?: string }) {
  const c = cur != null && prev != null ? change(cur, prev) : null;
  const good = c == null ? null : invert ? c < 0 : c > 0;
  return (
    <div className="kpi">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      <div className="kpi-foot">
        {c != null ? (
          <span className={`delta ${good ? "up" : c === 0 ? "" : "down"}`}>
            <span aria-hidden>{c > 0 ? "▲" : c < 0 ? "▼" : "■"}</span> {pct(Math.abs(c))}
            <span className="sr">{c > 0 ? " increase" : c < 0 ? " decrease" : " no change"}</span>
          </span>
        ) : null}
        <span className="muted">{note ?? (c != null ? "vs previous 28 days" : "")}</span>
      </div>
    </div>
  );
}

export function RangeTabs({ base, range }: { base: string; range: Range }) {
  const items: [Range, string][] = [["28d", "Last 28 days"], ["90d", "Last 90 days"], ["16m", "16 months"]];
  return (
    <nav className="tabs" aria-label="Date range">
      {items.map(([r, label]) => (
        <Link key={r} href={`${base}?range=${r}`} className={r === range ? "tab active" : "tab"} aria-current={r === range ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function Card({
  title, count, tone, hint, children,
}: { title: string; count?: number; tone?: "critical" | "serious" | "good" | "info"; hint?: string; children: React.ReactNode }) {
  return (
    <section className="card">
      <header className="card-head">
        <h3>{title}</h3>
        {count != null && <span className={`badge ${tone ?? "info"}`}>{count}</span>}
      </header>
      {hint && <p className="card-hint">{hint}</p>}
      {children}
    </section>
  );
}

export function Severity({ level }: { level: string }) {
  const icon = level === "high" ? "●" : level === "medium" ? "◆" : "○";
  return <span className={`sev ${level}`}><span aria-hidden>{icon}</span> {level}</span>;
}
