"use server";

import { revalidatePath } from "next/cache";
import { q } from "@/lib/db";
import { requireAdmin } from "@/lib/viewer";

// Log a completion for an assisted or manual job that has no automatic run log.
export async function markDone(form: FormData) {
  await requireAdmin();
  const jobId = Number(form.get("job_id"));
  const note = String(form.get("note") ?? "").trim().slice(0, 500) || null;
  if (!Number.isInteger(jobId) || jobId <= 0) return;
  await q(
    `insert into job_runs (job_id, status, note)
     select id, 'ok', $2 from jobs where id = $1 and run_source = 'log'`,
    [jobId, note],
  );
  revalidatePath("/schedule");
}
