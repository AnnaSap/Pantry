-- 0002 · items are products, not categories.
--
-- The original baseline had entries that name a category or an either/or pair
-- ("פירות", "תבלינים", "קוסקוס / בורגול"). A category can't be pinned to one
-- supermarket product or priced, so each such row becomes concrete products
-- in the same category, carrying the old row's numbers. Rows the household
-- added or renamed themselves are untouched; names that already exist are
-- skipped (the items_name_unique index decides). Safe to run again: once the
-- old rows are gone there is nothing left to split.

create table if not exists schema_migrations (
  name        text primary key,
  applied_at  timestamptz not null default now()
);

do $$
declare
  pair     record;
  old_row  items%rowtype;
  new_name text;
begin
  for pair in
    select * from (values
      ('פירות',                   array['תפוחים', 'בננות', 'תפוזים']),
      ('חלבון קפוא',              array['חזה עוף קפוא', 'דג קפוא']),
      ('קוסקוס / בורגול',         array['קוסקוס', 'בורגול']),
      ('קטניות',                  array['עדשים', 'חומוס (גרגרים)']),
      ('שימורים (תירס/טונה)',     array['תירס בשימורים', 'טונה בשימורים']),
      ('רטבים',                   array['קטשופ', 'מיונז', 'חרדל']),
      ('תבלינים',                 array['מלח', 'פלפל שחור', 'פפריקה', 'כמון']),
      ('קפה / תה',                array['קפה', 'תה']),
      ('נייר אפייה / אלומיניום',  array['נייר אפייה', 'נייר אלומיניום']),
      ('לחם (מקפיא)',             array['לחם'])
    ) as v(old_name, new_names)
  loop
    select * into old_row from items where lower(name) = lower(pair.old_name) limit 1;
    if not found then continue; end if;

    foreach new_name in array pair.new_names loop
      insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, missing, sort_order)
      values (substr(md5(random()::text), 1, 7), new_name, old_row.min_qty, old_row.baseline_qty,
              old_row.qty, '', old_row.level, old_row.category, old_row.missing, old_row.sort_order)
      on conflict (lower(name)) do nothing;
    end loop;

    delete from items where id = old_row.id;
  end loop;
end $$;

insert into schema_migrations (name) values ('0002_concrete_items.sql') on conflict do nothing;
