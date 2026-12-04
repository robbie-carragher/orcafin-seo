import { cookies } from "next/headers";
import { COOKIE, authConfig, verifyToken } from "./session";

export type Viewer = { admin: true; clientId: null } | { admin: false; clientId: string };

// The signed-in role for this request. Local dev with login off = admin.
export async function viewer(): Promise<Viewer> {
  const { secret, required } = authConfig();
  if (!required) return { admin: true, clientId: null };
  const role = await verifyToken((await cookies()).get(COOKIE)?.value, secret);
  if (role === "admin") return { admin: true, clientId: null };
  if (role) return { admin: false, clientId: role.slice(2) };
  throw new Error("Not signed in"); // middleware normally stops this first
}

export async function requireAdmin() {
  const v = await viewer();
  if (!v.admin) throw new Error("Not allowed");
}
