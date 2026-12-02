-- PageSpeed detail: Google's diagnosis per test, and how many runs the stored result is the median of.
alter table public.psi_runs add column if not exists runs integer;
alter table public.psi_runs add column if not exists perf_min numeric;
alter table public.psi_runs add column if not exists perf_max numeric;
alter table public.psi_runs add column if not exists lcp_element text;
alter table public.psi_runs add column if not exists cls_culprits jsonb;
alter table public.psi_runs add column if not exists audits jsonb;
