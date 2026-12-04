import { Card } from "@/components/ui";
import type { LeadWeek } from "@/lib/queries";
import { int, longDate } from "@/lib/format";

type Data = { names: string[]; weeks: LeadWeek[]; lead28: number; leadPrev28: number } | null;

const LABEL: Record<string, string> = {
  generate_lead: "Form leads",
  phone_click: "Phone clicks",
  email_click: "Email clicks",
  cta_click: "CTA clicks",
};

export default function Leads({ data, clientView = false }: { data: Data; clientView?: boolean }) {
  if (!data) return null;
  const suspect = data.weeks.filter((w) => w.suspect).length;
  const silent = data.names.filter((n) => data.weeks.slice(0, 4).every((w) => !w.events[n]));
  return (
    <>
      <h2>Leads (GA4 key events), last 16 weeks</h2>
      <Card title="Lead events by week" count={data.lead28} tone={suspect ? "serious" : "info"}
        hint={`${int(data.lead28)} form leads in the latest 28 days (${int(data.leadPrev28)} the 28 before). All traffic sources, not organic only.`}>
        {suspect > 0 && (
          <p className="note warn">
            {suspect} week{suspect > 1 ? "s" : ""} flagged: an event fired more often than there were sessions.
            {clientView
              ? " These counts came from a tracking error, not real enquiries, and are excluded from reporting."
              : " That is a tag firing on page load or every click, not real enquiries. Leave those weeks out of client reports."}
          </p>
        )}
        {silent.length > 0 && (
          <p className="note">
            No {silent.map((n) => LABEL[n] ?? n).join(", ").toLowerCase()} recorded in the last 4 weeks.
            {clientView
              ? " Orcafin is checking that this tracking still works."
              : " Check the tag still fires: click the phone number or email link on the live site and watch GA4 Realtime."}
          </p>
        )}
        <div className="table-scroll tall x-scroll">
          <table>
            <thead>
              <tr>
                <th>Week of</th><th className="num">Sessions</th>
                {data.names.map((n) => <th key={n} className="num">{LABEL[n] ?? n}</th>)}
                <th></th>
              </tr>
            </thead>
            <tbody>{data.weeks.map((w) => (
              <tr key={w.week} className={w.suspect ? "row-suspect" : undefined}>
                <td>{longDate(w.week)}</td>
                <td className="num">{int(w.sessions)}</td>
                {data.names.map((n) => <td key={n} className="num">{w.events[n] ? int(w.events[n]) : "-"}</td>)}
                <td className="small">{w.suspect ? "Suspect" : ""}</td>
              </tr>))}</tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
