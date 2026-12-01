import Link from "next/link";
import { listSites } from "@/lib/queries";
import { change, compact, longDate, pct } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function Home() {
  const sites = await listSites();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Clients</h1>
          <div className="meta">Search Console totals for the latest 28 days of data, compared with the 28 days before.</div>
        </div>
      </div>
      {sites.length === 0 ? (
        <p className="muted">No active sites yet. Run python -m workers.auth_google to register properties.</p>
      ) : (
        <div className="site-list">
          {sites.map((s) => {
            const c = change(s.clicks, s.prev_clicks);
            return (
              <Link key={s.id} href={`/p/${s.id}`} className="site">
                <div className="site-client">{s.client ?? "No client assigned"}</div>
                <div className="site-domain">{s.domain}</div>
                <div className="site-stats">
                  <div className="site-stat">
                    <div className="v">{compact(s.clicks)}</div>
                    <div className="l">
                      Clicks{" "}
                      {c != null && (
                        <span className={c >= 0 ? "delta up" : "delta down"}>
                          {c >= 0 ? "▲" : "▼"} {pct(Math.abs(c), 0)}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="site-stat">
                    <div className="v">{compact(s.impressions)}</div>
                    <div className="l">Impressions</div>
                  </div>
                  <div className="site-stat">
                    <div className="v">{s.high_issues ?? "-"}</div>
                    <div className="l">High crawl issues</div>
                  </div>
                </div>
                <div className="pill-row">
                  <span className={s.gsc_site_url ? "pill" : "pill off"}>Search Console{s.end ? ` to ${longDate(s.end)}` : ""}</span>
                  <span className={s.ga4_property_id ? "pill" : "pill off"}>GA4</span>
                  <span className={s.last_crawl ? "pill" : "pill off"}>Crawl{s.last_crawl ? ` ${longDate(s.last_crawl)}` : ""}</span>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </>
  );
}
