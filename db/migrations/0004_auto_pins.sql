-- 0004 · automatic pins: when nobody pinned a product for an item, a run
-- searches the chain and pins the cheapest fit itself, marked auto so the
-- next run refreshes it and the pin screen shows it can be overridden.

create table if not exists schema_migrations (
  name        text primary key,
  applied_at  timestamptz not null default now()
);

alter table provider_products add column if not exists auto boolean not null default false;

insert into schema_migrations (name) values ('0004_auto_pins.sql') on conflict do nothing;
