// Signed session cookie: "<expiry-ms>.<hmac>". Works in the Edge middleware and in Node.
export const COOKIE = "osd_session";
export const MAX_AGE_S = 60 * 60 * 24 * 30; // 30 days

const enc = new TextEncoder();

async function key(secret: string) {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

function hex(buf: ArrayBuffer) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sign(value: string, secret: string) {
  return hex(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(value)));
}

export function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function makeToken(secret: string) {
  const exp = String(Date.now() + MAX_AGE_S * 1000);
  return `${exp}.${await sign(exp, secret)}`;
}

export async function verifyToken(token: string | undefined, secret: string) {
  if (!token) return false;
  const [exp, mac] = token.split(".");
  if (!exp || !mac || Number(exp) < Date.now()) return false;
  return safeEqual(mac, await sign(exp, secret));
}

/**
 * Login is required on Vercel (VERCEL=1) or wherever REQUIRE_LOGIN=1, and fails closed there
 * if the password is not configured. On your Mac (bound to localhost) it is off unless you set
 * DASHBOARD_PASSWORD and AUTH_SECRET.
 */
export function authConfig() {
  const password = process.env.DASHBOARD_PASSWORD ?? "";
  const secret = process.env.AUTH_SECRET ?? "";
  const configured = password.length >= 12 && secret.length >= 32;
  return { password, secret, configured, required: process.env.VERCEL === "1" || process.env.REQUIRE_LOGIN === "1" || configured };
}
