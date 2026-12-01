export const int = (n: number | null | undefined) =>
  n == null ? "-" : Math.round(n).toLocaleString("en-CA");

export const compact = (n: number | null | undefined) =>
  n == null
    ? "-"
    : Math.abs(n) >= 10_000
      ? new Intl.NumberFormat("en-CA", { notation: "compact", maximumFractionDigits: 1 }).format(n)
      : Math.round(n).toLocaleString("en-CA");

export const pct = (n: number | null | undefined, digits = 1) =>
  n == null ? "-" : `${(n * 100).toFixed(digits)}%`;

export const pos = (n: number | null | undefined) => (n == null ? "-" : n.toFixed(1));

export function change(cur: number | null, prev: number | null) {
  if (cur == null || prev == null || prev === 0) return null;
  return (cur - prev) / prev;
}

export const shortDate = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric" });

export const longDate = (iso: string | null | undefined) =>
  iso
    ? new Date(`${iso}T12:00:00`).toLocaleDateString("en-CA", { year: "numeric", month: "short", day: "numeric" })
    : "-";

export function pathOf(url: string) {
  try {
    const u = new URL(url);
    return u.pathname + u.search || "/";
  } catch {
    return url;
  }
}

export const ISSUE_LABELS: Record<string, string> = {
  status_4xx: "Broken page (4xx)",
  status_5xx: "Server error (5xx)",
  no_response: "No response",
  blocked_by_robots: "Blocked by robots.txt",
  internal_redirect: "Internal redirect",
  non_indexable_200: "Live page set to noindex / non-indexable",
  title_missing: "Missing title",
  title_too_long: "Title too long",
  title_too_short: "Title too short",
  title_duplicate: "Duplicate title",
  meta_description_missing: "Missing meta description",
  meta_description_too_long: "Meta description too long",
  meta_description_too_short: "Meta description too short",
  meta_description_duplicate: "Duplicate meta description",
  h1_missing: "Missing H1",
  h1_multiple: "Multiple H1s",
  h1_duplicate: "Duplicate H1",
  thin_content: "Thin content",
  deep_page: "Deep page (4+ clicks)",
  weak_internal_links: "Weak internal linking",
  slow_response: "Slow server response",
};

export const SEVERITY_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };
