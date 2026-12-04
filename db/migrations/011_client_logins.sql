-- Client logins: one password per client, stored only as a scrypt hash.
-- A client login sees only its own client's sites, read-only.
-- Set or reset with: cd web && node scripts/client-login.mjs <client-slug>
create table if not exists public.client_logins (
  client_id     uuid primary key references public.clients(id) on delete cascade,
  password_hash text not null,               -- scrypt$<salt hex>$<hash hex>
  created_at    timestamptz not null default now(),
  last_login_at timestamptz
);
alter table public.client_logins enable row level security;
