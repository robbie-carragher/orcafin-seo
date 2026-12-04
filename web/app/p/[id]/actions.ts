"use server";

import { revalidatePath } from "next/cache";
import { q } from "@/lib/db";
import { requireAdmin } from "@/lib/viewer";

// Add one work log entry for a site.
export async function addWork(form: FormData) {
  await requireAdmin();
  const propertyId = String(form.get("property_id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(propertyId)) return;
  const doneOn = String(form.get("done_on") ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(doneOn)) return;
  const category = String(form.get("category") ?? "other").slice(0, 40);
  const description = String(form.get("description") ?? "").trim().slice(0, 1000);
  if (!description) return;
  const page = String(form.get("page") ?? "").trim().slice(0, 500) || null;
  const hoursRaw = String(form.get("hours") ?? "").trim();
  const hours = hoursRaw === "" ? null : Number(hoursRaw);
  if (hours != null && (!Number.isFinite(hours) || hours < 0 || hours > 24)) return;
  await q(
    `insert into work_log (property_id, done_on, category, page, description, hours)
     values ($1, $2, $3, $4, $5, $6)`,
    [propertyId, doneOn, category, page, description, hours],
  );
  revalidatePath(`/p/${propertyId}`);
}
