-- Numbers entered by hand from tools without API access (Ahrefs DR, backlinks, AI responses).
create table if not exists manual_metrics (
  property_id  uuid not null references properties(id) on delete cascade,
  as_of        date not null,
  source       text not null,
  metric       text not null,
  value        numeric not null,
  note         text,
  primary key (property_id, as_of, source, metric)
);
alter table manual_metrics enable row level security;
