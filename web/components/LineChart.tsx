"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type Point = { x: string; y: number };

function niceScale(v: number, target = 4) {
  if (v <= 0) return { max: target, step: 1 };
  const raw = v / target;
  const exp = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / exp;
  let step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * exp;
  if (step < 1) step = 1; // counts are whole numbers
  return { max: Math.ceil(v / step) * step, step };
}

const fmtNum = (n: number) => Math.round(n).toLocaleString("en-CA");
const fmtAxis = (n: number) =>
  n >= 10_000 ? new Intl.NumberFormat("en-CA", { notation: "compact", maximumFractionDigits: 1 }).format(n) : fmtNum(n);
const fmtDate = (iso: string, weekly: boolean) => {
  const d = new Date(`${iso}T12:00:00`);
  return weekly
    ? `Week of ${d.toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" })}`
    : d.toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
};
const fmtTick = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric" });

export default function LineChart({
  title, points, label, weekly = false, height = 220,
}: { title: string; points: Point[]; label: string; weekly?: boolean; height?: number }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    if (!wrap.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, Math.floor(e.contentRect.width))));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);

  const m = { top: 12, right: 16, bottom: 28, left: 48 };
  const iw = width - m.left - m.right;
  const ih = height - m.top - m.bottom;
  const { max, step } = useMemo(() => niceScale(Math.max(0, ...points.map((p) => p.y))), [points]);
  const n = points.length;
  const xAt = (i: number) => m.left + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const yAt = (v: number) => m.top + ih - (v / max) * ih;
  const path = points.map((p, i) => `${i ? "L" : "M"}${xAt(i).toFixed(1)},${yAt(p.y).toFixed(1)}`).join("");
  const yTicks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step);
  const tickEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 90))));
  const total = points.reduce((s, p) => s + p.y, 0);

  function onMove(e: React.PointerEvent<SVGRectElement>) {
    const r = (e.currentTarget as SVGRectElement).getBoundingClientRect();
    const rel = (e.clientX - r.left) / r.width;
    setHover(Math.max(0, Math.min(n - 1, Math.round(rel * (n - 1)))));
  }
  function onKey(e: React.KeyboardEvent) {
    if (!n) return;
    if (e.key === "ArrowRight") setHover((h) => Math.min(n - 1, (h ?? -1) + 1));
    if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? n) - 1));
    if (e.key === "Escape") setHover(null);
  }

  const hp = hover != null ? points[hover] : null;
  const tipLeft = hover != null ? Math.min(Math.max(xAt(hover) + 12, 0), width - 190) : 0;

  return (
    <figure className="chart">
      <figcaption className="chart-head">
        <span className="chart-title">{title}</span>
        <span className="chart-sub">{fmtNum(total)} total</span>
      </figcaption>
      <div ref={wrap} className="chart-plot" style={{ height }}>
        {width === 0 ? null : n === 0 ? (
          <p className="empty">No data for this period yet.</p>
        ) : (
          <svg
            width={width} height={height} role="img" tabIndex={0} onKeyDown={onKey}
            onBlur={() => setHover(null)}
            aria-label={`${title}: ${n} points, total ${fmtNum(total)}. Use arrow keys to read values.`}
          >
            {yTicks.map((t) => (
              <g key={t}>
                <line x1={m.left} x2={m.left + iw} y1={yAt(t)} y2={yAt(t)} className="grid" />
                <text x={m.left - 8} y={yAt(t)} className="axis" textAnchor="end" dominantBaseline="middle">
                  {fmtAxis(t)}
                </text>
              </g>
            ))}
            {points.map((p, i) =>
              i % tickEvery === 0 ? (
                <text key={p.x} x={xAt(i)} y={height - 8} className="axis" textAnchor="middle">{fmtTick(p.x)}</text>
              ) : null,
            )}
            <path d={path} className="line" />
            {hp && hover != null && (
              <g>
                <line x1={xAt(hover)} x2={xAt(hover)} y1={m.top} y2={m.top + ih} className="crosshair" />
                <circle cx={xAt(hover)} cy={yAt(hp.y)} r={4.5} className="dot" />
              </g>
            )}
            <rect
              x={m.left} y={m.top} width={iw} height={ih} fill="transparent"
              onPointerMove={onMove} onPointerLeave={() => setHover(null)}
            />
          </svg>
        )}
        {hp && (
          <div className="tip" style={{ left: tipLeft, top: 8 }}>
            <div className="tip-date">{fmtDate(hp.x, weekly)}</div>
            <div className="tip-row">
              <span className="tip-key" />
              <strong>{fmtNum(hp.y)}</strong>
              <span className="muted">{label}</span>
            </div>
          </div>
        )}
      </div>
      {n > 0 && (
        <details className="chart-table">
          <summary>Show as table</summary>
          <div className="table-scroll">
            <table>
              <thead><tr><th>{weekly ? "Week of" : "Date"}</th><th className="num">{label}</th></tr></thead>
              <tbody>
                {[...points].reverse().map((p) => (
                  <tr key={p.x}><td>{p.x}</td><td className="num">{fmtNum(p.y)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </figure>
  );
}
