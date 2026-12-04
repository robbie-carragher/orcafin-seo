"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { COOKIE, MAX_AGE_S, authConfig, makeToken, safeEqual, type Role } from "@/lib/session";
import { q } from "@/lib/db";
import { checkPassword } from "@/lib/passwords";

export async function login(_: { error?: string } | undefined, form: FormData) {
  const { password, secret, configured } = authConfig();
  if (!configured) return { error: "Login is not configured on the server." };

  const given = String(form.get("password") ?? "");
  // Small fixed delay blunts rapid guessing.
  await new Promise((r) => setTimeout(r, 600));
  let role: Role | null = safeEqual(given, password) ? "admin" : null;
  if (!role && given.length >= 12) {
    const logins = await q<{ client_id: string; password_hash: string }>(
      "select client_id, password_hash from client_logins");
    const hit = logins.find((l) => checkPassword(given, l.password_hash));
    if (hit) {
      role = `c:${hit.client_id}`;
      await q("update client_logins set last_login_at = now() where client_id = $1", [hit.client_id]);
    }
  }
  if (!role) return { error: "Wrong password." };

  (await cookies()).set(COOKIE, await makeToken(secret, role), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_S,
  });
  redirect("/");
}

export async function logout() {
  (await cookies()).delete(COOKIE);
  redirect("/login");
}
