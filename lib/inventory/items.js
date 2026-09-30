// The pantry's items as the app edits them: the state it renders, adding,
// re-filing, weighing and dropping items, and the "last checked" stamp.
// Functions take the postgres.js client as their first argument, like
// quantities.js; refusals are InventoryErrors the handler turns into 4xx.

import { uid } from '../core/db.js';
import { CATEGORIES, categoryById, cleanName } from './catalog.js';
import { InventoryError, readItems } from './quantities.js';
import { baselineFor } from './seed.js';
import { defaultUnitWeight } from './weights.js';
import { defaultPackSize } from './packs.js';

const categoryOf = id => {
  const cat = categoryById(id);
  if (!cat) throw new InventoryError('unknown category', 'קטגוריה לא מוכרת');
  return cat;
};

// Everything the app renders: the items, when each list was last checked,
// and the categories (the browser has no copy of its own).
export async function readState(sql) {
  const items = await readItems(sql);
  const rows = await sql`select level, checked_at from checks`;
  const checks = {};
  for (const r of rows) checks[r.level] = new Date(r.checked_at).toISOString();
  return { items, checks, categories: CATEGORIES };
}

// Stamps a check list (daily / weekly) as looked at just now.
export async function touch(sql, level) {
  await sql`insert into checks (level, checked_at) values (${level}, now())
            on conflict (level) do update set checked_at = excluded.checked_at`;
}

// Adds an item, fully stocked so adding it doesn't put it on the list.
// A name may appear once across both lists, so the shopping list never shows
// the same thing twice either. Returns { added } or { existing } (the row
// that already has the name); an empty name does nothing ({}).
export async function addItem(sql, { name: raw, category }) {
  const name = cleanName(raw);
  if (!name) return {};
  const cat = categoryOf(category);

  const duplicate = async () => {
    const [existing] = await sql`select name, level, category from items
                                 where lower(name) = lower(${name}) limit 1`;
    return existing;
  };
  const existing = await duplicate();
  if (existing) return { existing };
  const [{ next }] = await sql`select coalesce(max(sort_order), 0) + 1 as next from items`;
  const min = cat.level === 'weekly' ? 2 : 1;
  const id = uid();
  try {
    await sql`insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, sort_order, unit_weight_g, pack_size)
              values (${id}, ${name}, ${min}, ${baselineFor(min)}, ${baselineFor(min)}, '',
                      ${cat.level}, ${cat.id}, ${next}, ${defaultUnitWeight(name)}, ${defaultPackSize(name)})`;
  } catch (e) {
    // Someone else added the same name between the check and the insert.
    if (e.code !== '23505') throw e;
    return { existing: await duplicate() };
  }
  return { added: id };
}

// Moving an item to another category moves it to that category's list.
export async function setCategory(sql, id, category) {
  const cat = categoryOf(category);
  await sql`update items set category = ${cat.id}, level = ${cat.level}, updated_at = now()
            where id = ${id}`;
}

// How much one pantry unit weighs, for products supermarkets sell by
// weight. Null / '' clears it (the item then can't be ordered by weight).
export async function setWeight(sql, id, grams) {
  const g = grams == null || grams === '' ? null : Math.round(Number(grams));
  if (g !== null && !(g > 0 && g <= 50000)) throw new InventoryError('bad weight', 'המשקל חייב להיות בין 1 ל־50000 גרם');
  await sql`update items set unit_weight_g = ${g}, updated_at = now() where id = ${id}`;
}

export async function dropItem(sql, id) {
  await sql`delete from items where id = ${id}`;
}
