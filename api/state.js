import { sql, uid, CATEGORIES, categoryById, cleanName, authConfigured, authorize } from '../lib/pantry.js';
import { defaultUnitWeight } from '../lib/weights.js';
import { readItems, count, purchase, purchaseMany, adjustMany, setThreshold, setBaseline, InventoryError } from '../lib/inventory.js';
import { consumeLine } from '../lib/consume.js';

// [name, threshold, unit, category] — the level follows from the category.
// Every item has a baseline (how much the house normally holds), a threshold
// (min_qty) and the quantity on hand. Under the threshold the item is on the
// shopping list; that is derived from the count, never stored. Buying adds
// what came home. Every entry is a product a supermarket sells, never a
// category, so it can be pinned to one product per provider for ordering.
const baselineFor = threshold => threshold * 2;

const DEFAULTS = [
  ['חלב', 1, '', 'dairy'],
  ['ביצים', 1, 'תבנית', 'dairy'],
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

async function seed() {
  await sql`delete from items`;
  await sql`delete from checks`;
  let n = 0;
  for (const [name, min, unit, category] of DEFAULTS) {
    await sql`insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, sort_order, unit_weight_g)
              values (${uid()}, ${name}, ${min}, ${baselineFor(min)}, ${baselineFor(min)}, ${unit},
                      ${categoryById(category).level}, ${category}, ${n++}, ${defaultUnitWeight(name)})`;
  }
}

async function readState() {
  const items = await readItems(sql);
  const rows = await sql`select level, checked_at from checks`;
  const checks = {};
  for (const r of rows) checks[r.level] = new Date(r.checked_at).toISOString();
  return { items, checks, categories: CATEGORIES };
}

async function touch(level) {
  await sql`insert into checks (level, checked_at) values (${level}, now())
            on conflict (level) do update set checked_at = excluded.checked_at`;
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');

  if (!process.env.POSTGRES_URL) {
    return res.status(500).json({ error: 'POSTGRES_URL is not set' });
  }
  if (!authConfigured) {
    return res.status(500).json({ error: 'Supabase auth env vars are not set' });
  }

  const auth = await authorize(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.message });

  try {
    if (req.method === 'GET') {
      const [{ count: n }] = await sql`select count(*)::int as count from items`;
      if (n === 0) await seed();
      return res.status(200).json(await readState());
    }

    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, POST');
      return res.status(405).json({ error: 'method not allowed' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});

    switch (body.action) {
      // Counting what's on the shelf. Under the threshold the item is on the
      // shopping list; back at it, it isn't — nothing to store.
      case 'qty': {
        const level = await count(sql, body.id, body.d);
        if (level) await touch(level);
        break;
      }
      // "I bought N of this."
      case 'bought':
        await purchase(sql, body.id, body.amount);
        break;
      // "Bought everything": [{id, amount, edited}] for the whole cart at once.
      case 'boughtAll':
        await purchaseMany(sql, body.items);
        break;
      // After cooking: "2 עגבניות, בצל, ביצים 3" typed into the search box.
      // Answers with the state plus what it took off and what it didn't find.
      case 'consume': {
        const consumed = await consumeLine(sql, body.line);
        for (const level of consumed.levels || []) await touch(level);
        return res.status(200).json({ ...(await readState()), consumed: { applied: consumed.applied, unmatched: consumed.unmatched } });
      }
      // Signed amounts on several items (the undo of a consume line).
      case 'adjust':
        for (const level of await adjustMany(sql, body.items)) await touch(level);
        break;
      case 'add': {
        const name = cleanName(body.name);
        if (!name) break;
        const cat = categoryById(body.category);
        if (!cat) return res.status(400).json({ error: 'unknown category' });

        // A name may appear once across both lists, so the shopping list
        // never shows the same thing twice either.
        const duplicate = async () => {
          const [existing] = await sql`select name, level, category from items
                                       where lower(name) = lower(${name}) limit 1`;
          return existing;
        };
        let existing = await duplicate();
        if (!existing) {
          const [{ next }] = await sql`select coalesce(max(sort_order), 0) + 1 as next from items`;
          try {
            // A new item starts fully stocked, so adding it doesn't put it on the list.
            const min = cat.level === 'weekly' ? 2 : 1;
            await sql`insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, sort_order, unit_weight_g)
                      values (${uid()}, ${name}, ${min}, ${baselineFor(min)}, ${baselineFor(min)}, '',
                              ${cat.level}, ${cat.id}, ${next}, ${defaultUnitWeight(name)})`;
          } catch (e) {
            // Someone else added the same name between the check and the insert.
            if (e.code !== '23505') throw e;
            existing = await duplicate();
          }
        }
        if (existing) {
          return res.status(409).json({ error: 'duplicate', existing, state: await readState() });
        }
        break;
      }
      case 'setCategory': {
        const cat = categoryById(body.category);
        if (!cat) return res.status(400).json({ error: 'unknown category' });
        await sql`update items set category = ${cat.id}, level = ${cat.level}, updated_at = now()
                  where id = ${body.id}`;
        break;
      }
      // Edit mode: absolute values. Refused, with a message, when the baseline
      // would end up under the threshold; the count is never touched.
      case 'setMin':
        await setThreshold(sql, body.id, body.value);
        break;
      case 'setBaseline':
        await setBaseline(sql, body.id, body.value);
        break;
      // How much one pantry unit weighs, for products supermarkets sell by
      // weight. Null clears it (the item then can't be ordered by weight).
      case 'setWeight': {
        const grams = body.grams == null || body.grams === '' ? null : Math.round(Number(body.grams));
        if (grams !== null && !(grams > 0 && grams <= 50000)) return res.status(400).json({ error: 'bad weight' });
        await sql`update items set unit_weight_g = ${grams}, updated_at = now() where id = ${body.id}`;
        break;
      }
      case 'drop':
        await sql`delete from items where id = ${body.id}`;
        break;
      case 'reset':
        await seed();
        break;
      default:
        return res.status(400).json({ error: 'unknown action' });
    }

    return res.status(200).json(await readState());
  } catch (err) {
    if (err instanceof InventoryError) {
      return res.status(err.status).json({ error: err.code, message: err.message, state: await readState().catch(() => undefined) });
    }
    // The database's own guard on the same invariants.
    if (err.code === '23514') return res.status(400).json({ error: 'constraint', message: 'הערך לא תקין: הבייסליין לא יכול להיות מתחת לסף' });
    console.error(err);
    return res.status(500).json({ error: 'database error' });
  }
}
