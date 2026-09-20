-- הרצה חד־פעמית ב־SQL Editor של Neon

create table if not exists items (
  id          text primary key,
  name        text not null,
  min_qty     integer not null default 1,
  unit        text not null default '',
  level       text not null check (level in ('daily','weekly')),
  missing     boolean not null default false,
  sort_order  integer not null default 0,
  updated_at  timestamptz not null default now()
);

create table if not exists checks (
  level       text primary key,
  checked_at  timestamptz not null
);

create index if not exists items_level_idx on items (level, sort_order);
