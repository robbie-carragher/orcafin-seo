import Link from "next/link";
import { listJobs, type JobState } from "@/lib/queries";
import { longDate } from "@/lib/format";
import { markDone } from "./actions";

export const dynamic = "force-dynamic";

const STATE_LABEL: Record<JobState, string> = {
  failed: "Failed",
  overdue: "Overdue",
  never: "Never run",
  due: "Due",
  upcoming: "Upcoming",
  ok: "Done",
};

const LANE_LABEL: Record<string, string> = {
  "auto-cloud": "Auto (cloud)",
  "auto-mac": "Auto (Mac)",
  assisted: "Assisted",
  manual: "Manual",
};

function ordinal(n: number) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th";
  return `${n}${s}`;
}

function cadenceLabel(c: string, dueDay?: number | null) {
  if (dueDay) return dueDay >= 31 ? "Monthly, last day" : `Monthly, on the ${ordinal(dueDay)}`;
  if (c === "1 day") return "Daily";
  if (c === "7 days") return "Weekly";
  if (c === "1 mon") return "Monthly";
  return c;
}

export default async function Schedule({ searchParams }: { searchParams: Promise<{ site?: string }> }) {
  const { site } = await searchParams;
  const jobs = await listJobs(site);
  const count = (s: JobState) => jobs.filter((j) => j.state === s).length;
  const attention = count("failed") + count("overdue") + count("never");

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb"><Link href="/">Clients</Link> / Schedule</div>
          <h1>Schedule</h1>
          <div className="meta">
            Recurring jobs per site. Automatic jobs read their last run from the pull and crawl logs;
            assisted and manual jobs are marked done here.
          </div>
        </div>
        {site && <Link href="/schedule" className="small">Show all sites</Link>}
      </div>

      <div className="kpis">
        <div className="kpi"><div className="kpi-label">Need attention</div><div className="kpi-value">{attention}</div>
          <div className="kpi-foot muted">Failed, overdue or never run</div></div>
        <div className="kpi"><div className="kpi-label">Due now</div><div className="kpi-value">{count("due")}</div>
          <div className="kpi-foot muted">Inside the grace period</div></div>
        <div className="kpi"><div className="kpi-label">Up to date</div><div className="kpi-value">{count("ok")}</div>
          <div className="kpi-foot muted">of {jobs.length} jobs</div></div>
      </div>

      <h2>Jobs</h2>
      {jobs.length === 0 ? (
        <p className="empty">No jobs yet. Apply db/migrations/007_jobs.sql to seed them.</p>
      ) : (
        <section className="card">
          <div className="x-scroll">
            <table className="jobs">
              <thead>
                <tr>
                  <th>Status</th><th>Task</th><th>Site</th><th>How</th><th>Every</th>
                  <th>Last run</th><th>Next due</th><th></th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td><span className={`job-state ${j.state}`}>{STATE_LABEL[j.state]}</span></td>
                    <td>
                      {j.task}
                      {j.notes && <span className="cell-sub">{j.notes}</span>}
                      {j.last_status === "error" && j.last_note && <span className="cell-sub err">{j.last_note}</span>}
                    </td>
                    <td><Link href={`/p/${j.property_id}`}>{j.domain}</Link></td>
                    <td className="small">{LANE_LABEL[j.lane] ?? j.lane}</td>
                    <td className="small">{cadenceLabel(j.cadence, j.due_day)}</td>
                    <td className="num">{longDate(j.last_run_at)}</td>
                    <td className="num">{longDate(j.next_due)}</td>
                    <td>
                      {j.run_source === "log" && (
                        <form action={markDone} className="done-form">
                          <input type="hidden" name="job_id" value={j.id} />
                          <input type="text" name="note" placeholder="Note (optional)" aria-label={`Note for ${j.task}`} />
                          <button type="submit">Mark done</button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
