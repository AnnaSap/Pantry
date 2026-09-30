-- 0008 · a finished run stays open until someone in the household places the
-- order on the chain's site and marks it here ("הוזמנה"). ordered_at null =
-- open; the app shows "הושלמה" only once it is set. Idempotent.

create table if not exists schema_migrations (
  name        text primary key,
  applied_at  timestamptz not null default now()
);

alter table order_runs add column if not exists ordered_at timestamptz;
alter table order_runs add column if not exists ordered_by text;

insert into schema_migrations (name) values ('0008_run_ordered.sql') on conflict do nothing;
