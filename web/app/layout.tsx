import "./globals.css";
import Link from "next/link";
import type { Metadata } from "next";
import SignOut from "@/components/SignOut";

export const metadata: Metadata = {
  title: "Orcafin SEO",
  description: "Client SEO dashboard",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      {/* Browser extensions (e.g. ColorZilla) add attributes to <body>; ignore those mismatches. */}
      <body suppressHydrationWarning>
        <header className="topbar">
          <Link href="/" className="brand">Orcafin SEO</Link>
          <nav className="topnav" aria-label="Main">
            <Link href="/">Clients</Link>
            <Link href="/schedule">Schedule</Link>
          </nav>
          <SignOut />
        </header>
        <main className="wrap">{children}</main>
      </body>
    </html>
  );
}
