-- Monthly reporting support: watchlist, service pages, tool-intent exclusions,
-- GA4 key events, and a work log.

create table if not exists watchlist_keywords (
  id           bigserial primary key,
  property_id  uuid not null references properties(id) on delete cascade,
  keyword      text not null,
  owning_page  text not null,          -- path, e.g. /services/software-localization/
  kind         text,                   -- e.g. 'Commercial priority', 'Head term, long-horizon'
  sort         integer not null default 0,
  active       boolean not null default true,
  unique (property_id, keyword)
);

create table if not exists service_pages (
  id           bigserial primary key,
  property_id  uuid not null references properties(id) on delete cascade,
  path         text not null,
  label        text not null,
  sort         integer not null default 0,
  unique (property_id, path)
);

-- Regex patterns (Postgres ~*) for queries that are not commercial demand.
-- property_id null = applies to every site.
create table if not exists query_exclusions (
  id           bigserial primary key,
  property_id  uuid references properties(id) on delete cascade,
  pattern      text not null,
  label        text not null
);

-- GA4 events by day and landing page (only the events listed in the worker).
create table if not exists ga4_events_daily (
  property_id  uuid not null references properties(id) on delete cascade,
  date         date not null,
  event_name   text not null,
  landing_page text not null,
  event_count  integer not null,
  fetched_at   timestamptz not null default now(),
  primary key (property_id, date, event_name, landing_page)
);

create table if not exists work_log (
  id           bigserial primary key,
  property_id  uuid not null references properties(id) on delete cascade,
  done_on      date not null,
  category     text not null,          -- technical / redirects / on-page / content / reporting / links
  page         text,
  description  text not null,          -- what changed and the intended effect
  hours        numeric,
  created_at   timestamptz not null default now()
);
create index if not exists work_log_prop_date on work_log (property_id, done_on);

alter table watchlist_keywords enable row level security;
alter table service_pages      enable row level security;
alter table query_exclusions   enable row level security;
alter table ga4_events_daily   enable row level security;
alter table work_log           enable row level security;

-- Global tool-intent patterns: "translate X to Y" style queries.
insert into query_exclusions (property_id, pattern, label)
select null, p, l from (values
  ('^(translate|translator|translation of)\M', 'starts with translate / translator'),
  ('\m(to|in|into) (english|chinese|french|spanish|korean|japanese|arabic|punjabi|tagalog|vietnamese|russian|ukrainian|hindi|portuguese|german|italian|farsi|persian)\M', 'language pair'),
  ('\mmeaning\M', 'word meaning lookups')
) v(p, l)
where not exists (select 1 from query_exclusions where property_id is null);
