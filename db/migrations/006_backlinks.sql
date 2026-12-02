-- Backlinks: tracked domains, authority snapshots, individual links and referring domains.
-- Already applied to the live database on 2026-12-01 as migration "backlinks_moz_bing"
-- (version 20261201011241). This file brings the repo in line with it. Do not re-apply live.
-- Written with "if not exists" so it is safe on a fresh database and a no-op on the live one.

-- Domains we track backlinks for: client sites (property_id set) and competitors (is_competitor)
create table if not exists public.link_targets (
  id uuid primary key default gen_random_uuid(),
  property_id uuid references public.properties(id) on delete cascade,
  domain text not null,
  is_competitor boolean not null default false,
  label text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (property_id, domain)
);
alter table public.link_targets enable row level security;

-- Domain-level authority snapshots (one row per target per provider per day)
create table if not exists public.backlink_metrics (
  target_id uuid not null references public.link_targets(id) on delete cascade,
  provider text not null check (provider in ('moz','bing','gsc','ahrefs')),
  as_of date not null default current_date,
  domain_authority numeric,
  page_authority numeric,
  spam_score numeric,
  linking_root_domains integer,
  nofollow_linking_root_domains integer,
  deleted_linking_root_domains integer,
  external_backlinks integer,
  raw jsonb,
  fetched_at timestamptz not null default now(),
  primary key (target_id, provider, as_of)
);
alter table public.backlink_metrics enable row level security;

-- Individual links. Upserted, so re-pulls update last_fetched instead of duplicating.
create table if not exists public.backlinks (
  id bigint generated always as identity primary key,
  target_id uuid not null references public.link_targets(id) on delete cascade,
  provider text not null check (provider in ('moz','bing','gsc','ahrefs')),
  source_url text not null,
  target_url text not null,
  source_domain text,
  anchor_text text,
  nofollow boolean,
  redirect boolean,
  source_domain_authority numeric,
  source_page_authority numeric,
  source_spam_score numeric,
  first_seen date,
  last_seen date,
  lost_at date,
  first_fetched timestamptz not null default now(),
  last_fetched timestamptz not null default now(),
  unique (target_id, provider, source_url, target_url)
);
create index if not exists backlinks_target_idx on public.backlinks (target_id, provider);
create index if not exists backlinks_source_domain_idx on public.backlinks (source_domain);
alter table public.backlinks enable row level security;

-- Referring domains (aggregate per linking domain)
create table if not exists public.linking_domains (
  target_id uuid not null references public.link_targets(id) on delete cascade,
  provider text not null check (provider in ('moz','bing','gsc','ahrefs')),
  domain text not null,
  domain_authority numeric,
  spam_score numeric,
  linking_pages integer,
  nofollow_pages integer,
  deleted_pages integer,
  first_fetched timestamptz not null default now(),
  last_fetched timestamptz not null default now(),
  primary key (target_id, provider, domain)
);
alter table public.linking_domains enable row level security;

-- Seed targets from existing active properties (one per domain)
insert into public.link_targets (property_id, domain, label)
select distinct on (p.domain) p.id, p.domain, c.name
from public.properties p left join public.clients c on c.id = p.client_id
where p.active
order by p.domain, p.created_at
on conflict do nothing;
