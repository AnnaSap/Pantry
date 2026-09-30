// The list a new household starts with (and "reset" goes back to).

import { uid } from '../core/db.js';
import { categoryById } from './catalog.js';
import { defaultUnitWeight } from './weights.js';
import { defaultPackSize } from './packs.js';

// [name, threshold, unit, category] — the level follows from the category.
// Every item has a baseline (how much the house normally holds), a threshold
// (min_qty) and the quantity on hand. Under the threshold the item is on the
// shopping list; that is derived from the count, never stored. Buying adds
// what came home. Every entry is a product a supermarket sells, never a
// category, so it can be pinned to one product per provider for ordering.
export const baselineFor = threshold => threshold * 2;

export const DEFAULTS = [
  ['חלב', 1, '', 'dairy'],
  ['ביצים', 6, 'ביצה', 'dairy'],
  ['גבינה לבנה', 1, '', 'dairy'],
  ['גבינה צהובה', 1, '', 'dairy'],
  ['יוגורט', 2, '', 'dairy'],
  ['חמאה', 1, '', 'dairy'],
  ['עגבניות', 1, '', 'produce'],
  ['מלפפונים', 1, '', 'produce'],
  ['בצל', 1, '', 'produce'],
  ['תפוחים', 1, '', 'produce'],
  ['בננות', 1, '', 'produce'],
  ['תפוזים', 1, '', 'produce'],
  ['לימון', 1, '', 'produce'],
  ['לחם', 2, '', 'frozen'],
  ['חזה עוף קפוא', 2, '', 'frozen'],
  ['דג קפוא', 2, '', 'frozen'],
  ['אורז', 2, '', 'food'],
  ['פסטה', 2, '', 'food'],
  ['קוסקוס', 2, '', 'food'],
  ['בורגול', 2, '', 'food'],
  ['קמח', 2, '', 'food'],
  ['סוכר', 2, '', 'food'],
  ['עדשים', 2, '', 'food'],
  ['חומוס (גרגרים)', 2, '', 'food'],
  ['שמן', 2, '', 'food'],
  ['רסק עגבניות', 2, '', 'food'],
  ['תירס בשימורים', 2, '', 'food'],
  ['טונה בשימורים', 2, '', 'food'],
  ['קטשופ', 1, '', 'food'],
  ['מיונז', 1, '', 'food'],
  ['חרדל', 1, '', 'food'],
  ['מלח', 1, '', 'food'],
  ['פלפל שחור', 1, '', 'food'],
  ['פפריקה', 1, '', 'food'],
  ['כמון', 1, '', 'food'],
  ['קפה', 1, '', 'food'],
  ['תה', 1, '', 'food'],
  ['שקיות אשפה', 2, '', 'household'],
  ['נייר סופג', 2, '', 'household'],
  ['נייר אפייה', 1, '', 'household'],
  ['נייר אלומיניום', 1, '', 'household'],
  ['סבון כלים', 2, '', 'household'],
];

export async function seed(sql) {
  await sql`delete from items`;
  await sql`delete from checks`;
  let n = 0;
  for (const [name, min, unit, category] of DEFAULTS) {
    await sql`insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, sort_order, unit_weight_g, pack_size)
              values (${uid()}, ${name}, ${min}, ${baselineFor(min)}, ${baselineFor(min)}, ${unit},
                      ${categoryById(category).level}, ${category}, ${n++}, ${defaultUnitWeight(name)}, ${defaultPackSize(name)})`;
  }
}

// A fresh database starts with the default list.
export async function seedIfEmpty(sql) {
  const [{ count: n }] = await sql`select count(*)::int as count from items`;
  if (n === 0) await seed(sql);
}
