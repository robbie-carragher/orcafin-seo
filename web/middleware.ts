import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, authConfig, verifyToken } from "@/lib/session";

export async function middleware(req: NextRequest) {
  const { secret, configured, required } = authConfig();
  if (!required) return NextResponse.next(); // local dev without a password set

  if (!configured) {
    return new NextResponse("Dashboard login is not configured. Set DASHBOARD_PASSWORD (12+ chars) and AUTH_SECRET (32+ chars).", {
      status: 503,
    });
  }
  const role = await verifyToken(req.cookies.get(COOKIE)?.value, secret);
  if (role) {
    // Client logins never see the internal schedule.
    if (role !== "admin" && req.nextUrl.pathname.startsWith("/schedule")) {
      const url = req.nextUrl.clone();
      url.pathname = "/";
      url.search = "";
      return NextResponse.redirect(url);
    }
    const res = NextResponse.next();
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    return res;
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  // Node.js runtime reads secrets from the environment on every request.
  runtime: "nodejs",
  // Everything except the login page, Next internals and static files.
  matcher: ["/((?!login|_next/static|_next/image|favicon.ico|robots.txt).*)"],
};
