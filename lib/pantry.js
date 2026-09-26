import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';

// POSTGRES_URL is the Supavisor transaction-mode pooler connection string
// (port 6543) that the Vercel↔Supabase Marketplace integration injects.
// Transaction mode doesn't support prepared statements, so they're off.
export const sql = postgres(process.env.POSTGRES_URL, { prepare: false });

// Used only to ask Supabase "who does this access token belong to?" — the
// public-facing project key is enough for that (it never authorizes access
// to anyone else's data). The tables are only ever touched through `sql`
// above, never through this client.
const supabaseKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
export const authConfigured = Boolean(process.env.SUPABASE_URL && supabaseKey);
const authClient = authConfigured ? createClient(process.env.SUPABASE_URL, supabaseKey) : null;

// Verifies the bearer token with Supabase Auth. Any user that exists in the
// Supabase project is a household member — sign-ups are disabled there, so
// accounts only exist for people who were invited from the dashboard.
export async function authorize(req) {
  const header = req.headers['authorization'] || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return { status: 401, message: 'not signed in' };

  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data?.user) return { status: 401, message: 'session expired' };
  return { ok: true, email: data.user.email || '' };
}

// Short random ids, the kind every row in this database uses.
export const uid = () => Math.random().toString(36).slice(2, 9);

export const LEVELS = {
  daily:  { title: 'מקרר ומקפיא', check: 'בדיקה יומית' },
  weekly: { title: 'ארון',        check: 'בדיקה שבועית' },
};

// Display order. Every category belongs to exactly one level, so an item's
// level always follows from its category. The browser gets this list with the
// state, so this is the only place categories are defined.
export const CATEGORIES = [
  { id: 'produce',    level: 'daily',  name: 'ירקות ופירות' },
  { id: 'dairy',      level: 'daily',  name: 'חלבי וביצים' },
  { id: 'meat',       level: 'daily',  name: 'בשרי / דגים' },
  { id: 'frozen',     level: 'daily',  name: 'קפואים' },
  { id: 'food',       level: 'weekly', name: 'אוכל' },
  { id: 'toiletries', level: 'weekly', name: 'טואלטיקה' },
  { id: 'household',  level: 'weekly', name: 'מוצרים לבית (נייר וחומרי ניקוי)' },
];

export const categoryById = id => CATEGORIES.find(c => c.id === id);

// Names are unique regardless of case and spacing (the items_name_unique
// index compares lower(name), so stored names must already be collapsed).
export const cleanName = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60);

// The shopping list as the ordering runner sees it: every item under its
// threshold ("missing" is derived, never stored) with how many units bring
// it back to its baseline — the same rule the app and the digest use.
export const shoppingList = (db = sql) => db`
  select id as item_id, name, unit, category, level, unit_weight_g,
         (baseline_qty - qty)::int as qty
  from items where qty < min_qty order by sort_order, name`;

// What an order actually buys. A run is triggered by the shopping list
// (items under their threshold), but once an order is being made, every
// item that is under its baseline joins it too, topped up to the baseline —
// those carry `topup: true`. With nothing on the shopping list there is no
// order, however many items sit under their baseline.
export async function orderList(db = sql) {
  const rows = await db`
    select id as item_id, name, unit, category, level, unit_weight_g, qty < min_qty as missing,
           (baseline_qty - qty)::int as qty
    from items where qty < baseline_qty order by sort_order, name`;
  if (!rows.some(r => r.missing)) return [];
  return rows.map(({ missing, ...r }) => ({ ...r, topup: !missing }));
}
