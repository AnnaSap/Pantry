import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';

// POSTGRES_URL is the Supavisor transaction-mode pooler connection string
// (port 6543) that the Vercel↔Supabase Marketplace integration injects.
// Transaction mode doesn't support prepared statements, so they're off.
const sql = postgres(process.env.POSTGRES_URL, { prepare: false });

// Used only to ask Supabase "who does this access token belong to?" — the
// public-facing project key is enough for that (it never authorizes access
// to anyone else's data). The items/checks tables are only ever touched
// through the `sql` connection above, never through this client.
const supabaseKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
const authClient = createClient(process.env.SUPABASE_URL, supabaseKey);

// Household members allowed to use the app, e.g. "anna@example.com,partner@example.com".
const ALLOWED = (process.env.PANTRY_ALLOWED_EMAILS || '')
  .split(',')
  .map(e => e.trim().toLowerCase())
  .filter(Boolean);

const uid = () => Math.random().toString(36).slice(2, 9);

// [name, min, unit, level]
const DEFAULTS = [
  ['חלב', 1, '', 'daily'],
  ['ביצים', 1, 'תבנית', 'daily'],
  ['גבינה לבנה', 1, '', 'daily'],
  ['גבינה צהובה', 1, '', 'daily'],
  ['יוגורט', 2, '', 'daily'],
  ['חמאה', 1, '', 'daily'],
  ['עגבניות', 1, '', 'daily'],
  ['מלפפונים', 1, '', 'daily'],
  ['בצל', 1, '', 'daily'],
  ['פירות', 1, 'סוג', 'daily'],
  ['לימון', 1, '', 'daily'],
  ['לחם (מקפיא)', 2, '', 'weekly'],
  ['אורז', 2, '', 'weekly'],
  ['פסטה', 2, '', 'weekly'],
  ['קוסקוס / בורגול', 2, '', 'weekly'],
  ['קמח', 2, '', 'weekly'],
  ['סוכר', 2, '', 'weekly'],
  ['קטניות', 2, '', 'weekly'],
  ['שמן', 2, '', 'weekly'],
  ['רסק עגבניות', 2, '', 'weekly'],
  ['שימורים (תירס/טונה)', 2, '', 'weekly'],
  ['רטבים', 2, '', 'weekly'],
  ['תבלינים', 2, '', 'weekly'],
  ['קפה / תה', 2, '', 'weekly'],
  ['חלבון קפוא', 4, 'מנות', 'weekly'],
  ['שקיות אשפה', 2, '', 'weekly'],
  ['נייר סופג', 2, '', 'weekly'],
  ['נייר אפייה / אלומיניום', 2, '', 'weekly'],
  ['סבון כלים', 2, '', 'weekly'],
];

async function seed() {
  await sql`delete from items`;
  await sql`delete from checks`;
  let n = 0;
  for (const [name, min, unit, level] of DEFAULTS) {
    await sql`insert into items (id, name, min_qty, unit, level, sort_order)
              values (${uid()}, ${name}, ${min}, ${unit}, ${level}, ${n++})`;
  }
}

async function readState() {
  const items = await sql`select id, name, min_qty as min, unit, level, missing
                          from items order by sort_order, name`;
  const rows = await sql`select level, checked_at from checks`;
  const checks = {};
  for (const r of rows) checks[r.level] = new Date(r.checked_at).toISOString();
  return { items, checks };
}

async function touch(level) {
  await sql`insert into checks (level, checked_at) values (${level}, now())
            on conflict (level) do update set checked_at = excluded.checked_at`;
}

// Verifies the bearer token with Supabase Auth and checks the resulting
// email against the household allowlist.
async function authorize(req) {
  const header = req.headers['authorization'] || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return { status: 401, message: 'not signed in' };

  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data?.user?.email) return { status: 401, message: 'session expired' };

  if (!ALLOWED.includes(data.user.email.toLowerCase())) {
    return { status: 403, message: 'not a household member' };
  }
  return { ok: true };
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');

  if (!process.env.POSTGRES_URL) {
    return res.status(500).json({ error: 'POSTGRES_URL is not set' });
  }
  if (!process.env.SUPABASE_URL || !supabaseKey) {
    return res.status(500).json({ error: 'Supabase auth env vars are not set' });
  }
  if (!ALLOWED.length) {
    return res.status(500).json({ error: 'PANTRY_ALLOWED_EMAILS is not set' });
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
      case 'bought':
        await sql`update items set missing = false, updated_at = now() where id = ${body.id}`;
        break;
      case 'boughtAll':
        await sql`update items set missing = false, updated_at = now() where missing`;
        break;
      case 'add': {
        const name = String(body.name || '').trim().slice(0, 60);
        if (!name) break;
        const level = body.level === 'weekly' ? 'weekly' : 'daily';
        const [{ next }] = await sql`select coalesce(max(sort_order), 0) + 1 as next from items`;
        await sql`insert into items (id, name, min_qty, unit, level, sort_order)
                  values (${uid()}, ${name}, ${level === 'weekly' ? 2 : 1}, '', ${level}, ${next})`;
        break;
      }
      case 'bump':
        await sql`update items set min_qty = greatest(1, min_qty + ${body.d > 0 ? 1 : -1}),
                  updated_at = now() where id = ${body.id}`;
        break;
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
