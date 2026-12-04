import { Card } from "@/components/ui";
import type { WorkRow } from "@/lib/queries";
import { longDate, pathOf } from "@/lib/format";
import { addWork } from "@/app/p/[id]/actions";

const CATEGORIES = ["technical", "content", "on-page", "links", "reporting", "tracking", "meeting", "other"];

export default function WorkLog({ propertyId, data, clientView = false }: {
  propertyId: string; data: { rows: WorkRow[]; monthHours: number; monthItems: number }; clientView?: boolean;
}) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Vancouver" });
  return (
    <>
      <h2>{clientView ? "Work completed" : "Work log"}</h2>
      <Card title="Work done" count={data.rows.length || undefined}
        hint={`This month: ${data.monthItems} item${data.monthItems === 1 ? "" : "s"}, ${data.monthHours} hours.${clientView ? "" : " Feeds the monthly report."}`}>
        {!clientView && <form action={addWork} className="work-form">
          <input type="hidden" name="property_id" value={propertyId} />
          <input type="date" name="done_on" defaultValue={today} aria-label="Date" required />
          <select name="category" aria-label="Category" defaultValue="technical">
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <input type="text" name="page" placeholder="Page (optional)" aria-label="Page" />
          <input type="text" name="description" placeholder="What was done" aria-label="Description" required className="grow" />
          <input type="number" name="hours" placeholder="Hrs" aria-label="Hours" step="0.25" min="0" max="24" />
          <button type="submit">Add</button>
        </form>}
        {data.rows.length === 0 ? <p className="empty">Nothing logged yet.</p> : (
          <div className="table-scroll tall x-scroll">
            <table>
              <thead><tr><th>Date</th><th>Category</th><th>Work</th><th className="num">Hours</th></tr></thead>
              <tbody>{data.rows.map((r) => (
                <tr key={r.id}>
                  <td>{longDate(r.done_on)}</td>
                  <td className="small">{r.category}</td>
                  <td>{r.description}{r.page && <span className="cell-sub">{pathOf(r.page)}</span>}</td>
                  <td className="num">{r.hours ?? "-"}</td>
                </tr>))}</tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
