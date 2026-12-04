import "./globals.css";
import Link from "next/link";
import type { Metadata } from "next";
import SignOut from "@/components/SignOut";
import { viewer, type Viewer } from "@/lib/viewer";

export const metadata: Metadata = {
  title: "Orcafin SEO",
  description: "Client SEO dashboard",
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  let v: Viewer | null = null;
  try { v = await viewer(); } catch { v = null; } // not signed in (login page)
  return (
    <html lang="en" suppressHydrationWarning>
      {/* Browser extensions (e.g. ColorZilla) add attributes to <body>; ignore those mismatches. */}
      <body suppressHydrationWarning>
        <header className="topbar">
          <Link href="/" className="brand">Orcafin SEO</Link>
          {v?.admin && (
            <nav className="topnav" aria-label="Main">
              <Link href="/">Clients</Link>
              <Link href="/schedule">Schedule</Link>
            </nav>
          )}
          {v && !v.admin && <span className="muted small">SEO dashboard by Orcafin Web Solutions</span>}
          <SignOut />
        </header>
        <main className="wrap">{children}</main>
      </body>
    </html>
  );
}
