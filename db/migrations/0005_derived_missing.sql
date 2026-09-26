-- 0005 · "missing" is derived, never stored.
--
-- An item is on the shopping list exactly when its quantity is under its
-- threshold (qty < min_qty). The stored flag goes; an item that was marked
-- missing by hand while its count said otherwise is set one under its
-- threshold, so it stays on the list (the same conversion migration 0001
-- did). The invariants the app kept in code become constraints.

create table if not exists schema_migrations (
  name        text primary key,
  applied_at  timestamptz not null default now()
);

do $$
begin
  if exists (select 1 from information_schema.columns where table_name = 'items' and column_name = 'missing') then
    update items set qty = greatest(min_qty - 1, 0) where missing and qty >= min_qty;
    alter table items drop column missing;
  end if;
end $$;

-- Data may predate the app's own clamping; bring it in line before constraining.
update items set min_qty = 1 where min_qty < 1;
update items set baseline_qty = min_qty where baseline_qty < min_qty;
update items set qty = 0 where qty < 0;

alter table items drop constraint if exists items_min_qty_check;
alter table items add constraint items_min_qty_check check (min_qty >= 1);
alter table items drop constraint if exists items_baseline_check;
alter table items add constraint items_baseline_check check (baseline_qty >= min_qty);
alter table items drop constraint if exists items_qty_check;
alter table items add constraint items_qty_check check (qty >= 0);

insert into schema_migrations (name) values ('0005_derived_missing.sql') on conflict do nothing;
