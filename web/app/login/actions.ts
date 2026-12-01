"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { COOKIE, MAX_AGE_S, authConfig, makeToken, safeEqual } from "@/lib/session";

export async function login(_: { error?: string } | undefined, form: FormData) {
  const { password, secret, configured } = authConfig();
  if (!configured) return { error: "Login is not configured on the server." };

  const given = String(form.get("password") ?? "");
  // Small fixed delay blunts rapid guessing.
  await new Promise((r) => setTimeout(r, 600));
  if (!safeEqual(given, password)) return { error: "Wrong password." };

  (await cookies()).set(COOKIE, await makeToken(secret), {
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
