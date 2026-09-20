import { sql, CATEGORIES, categoryById, cleanName, authConfigured, authorize } from '../lib/pantry.js';

const uid = () => Math.random().toString(36).slice(2, 9);

// [name, threshold, unit, category] — the level follows from the category.
// Every item has a baseline (how much the house normally holds), a threshold
// (min_qty) and the quantity on hand. Dropping under the threshold puts the
// item on the shopping list; buying it restocks it to the baseline.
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
  ['פירות', 1, 'סוג', 'produce'],
  ['לימון', 1, '', 'produce'],
  ['לחם (מקפיא)', 2, '', 'frozen'],
  ['אורז', 2, '', 'food'],
  ['פסטה', 2, '', 'food'],
  ['קוסקוס / בורגול', 2, '', 'food'],
  ['קמח', 2, '', 'food'],
  ['סוכר', 2, '', 'food'],
  ['קטניות', 2, '', 'food'],
  ['שמן', 2, '', 'food'],
  ['רסק עגבניות', 2, '', 'food'],
  ['שימורים (תירס/טונה)', 2, '', 'food'],
  ['רטבים', 2, '', 'food'],
  ['תבלינים', 2, '', 'food'],
  ['קפה / תה', 2, '', 'food'],
  ['חלבון קפוא', 4, 'מנות', 'frozen'],
  ['שקיות אשפה', 2, '', 'household'],
  ['נייר סופג', 2, '', 'household'],
  ['נייר אפייה / אלומיניום', 2, '', 'household'],
  ['סבון כלים', 2, '', 'household'],
];

async function seed() {
  await sql`delete from items`;
  await sql`delete from checks`;
  let n = 0;
  for (const [name, min, unit, category] of DEFAULTS) {
    await sql`insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, sort_order)
              values (${uid()}, ${name}, ${min}, ${baselineFor(min)}, ${baselineFor(min)}, ${unit},
                      ${categoryById(category).level}, ${category}, ${n++})`;
  }
}

async function readState() {
  const items = await sql`select id, name, min_qty as min, baseline_qty as baseline, qty,
                                 unit, level, category, missing
                          from items order by sort_order, name`;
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
      const [{ count }] = await sql`select count(*)::int as count from items`;
      if (count === 0) await seed();
      return res.status(200).json(await readState());
    }

    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, POST');
      return res.status(405).json({ error: 'method not allowed' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});

    switch (body.action) {
      case 'toggle': {
        const rows = await sql`update items set missing = not missing, updated_at = now()
                               where id = ${body.id} returning level`;
        if (rows[0]) await touch(rows[0].level);
        break;
      }
      // The quantity on hand changed. Under the threshold the item goes on the
      // shopping list by itself, and comes off it once it's back at the threshold.
      case 'qty': {
        const d = body.d > 0 ? 1 : -1;
        const rows = await sql`update items set qty = greatest(0, qty + ${d}),
                                 missing = greatest(0, qty + ${d}) < min_qty, updated_at = now()
                               where id = ${body.id} returning level`;
        if (rows[0]) await touch(rows[0].level);
        break;
      }
      case 'bought':
        await sql`update items set missing = false, qty = greatest(qty, baseline_qty),
                  updated_at = now() where id = ${body.id}`;
        break;
      case 'boughtAll':
        await sql`update items set missing = false, qty = greatest(qty, baseline_qty),
                  updated_at = now() where missing`;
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
            await sql`insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, sort_order)
                      values (${uid()}, ${name}, ${min}, ${baselineFor(min)}, ${baselineFor(min)}, '',
                              ${cat.level}, ${cat.id}, ${next})`;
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
      // Edit mode's steppers. The baseline never sits under the threshold, and
      // moving the threshold re-decides whether the item belongs on the list.
      case 'bump': {
        const d = body.d > 0 ? 1 : -1;
        if (body.field === 'baseline') {
          await sql`update items set baseline_qty = greatest(min_qty, baseline_qty + ${d}),
                    updated_at = now() where id = ${body.id}`;
        } else {
          await sql`update items set min_qty = greatest(1, min_qty + ${d}),
                      baseline_qty = greatest(baseline_qty, min_qty + ${d}),
                      missing = qty < greatest(1, min_qty + ${d}), updated_at = now()
                    where id = ${body.id}`;
        }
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
    console.error(err);
    return res.status(500).json({ error: 'database error' });
  }
}
