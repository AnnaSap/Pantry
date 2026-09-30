-- 0007 · items sold in packs: the pantry counts single eggs / rolls, the
-- supermarket sells a tray of 12 / a pack of 30. pack_size = pantry units in
-- one product; a run orders ceil(units ÷ pack_size). The numbers are the same
-- as DEFAULT_PACK_SIZES in lib/inventory/packs.js. Idempotent.

create table if not exists schema_migrations (
  name        text primary key,
  applied_at  timestamptz not null default now()
);

alter table items add column if not exists pack_size integer check (pack_size > 0);

update items set pack_size = v.size
from (values
  ('ביצים', 12), ('ביצה', 12),
  ('נייר טואלט', 30)
) as v(name, size)
where items.pack_size is null and lower(btrim(items.name)) = lower(v.name);

-- The eggs are counted one by one now, not in trays.
update items set unit = 'ביצה' where lower(btrim(name)) = 'ביצים' and unit = 'תבנית';

insert into schema_migrations (name) values ('0007_pack_size.sql') on conflict do nothing;
