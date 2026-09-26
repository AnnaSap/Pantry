// The pantry's quantity rules, in one place and testable against a database.
//
// Every item is counted in units. "Missing" is never stored: an item is on
// the shopping list exactly when qty < min_qty (its threshold), and the list
// asks for baseline_qty − qty. Buying adds what was actually bought.
// Threshold and baseline are edited on their own and never touch the count;
// the baseline can't go under the threshold (a database constraint backs
// that up). Functions take the postgres.js client as their first argument.

export class InventoryError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'InventoryError';
    this.code = code;
    this.status = status;
  }
}

// The same rules the app applies to the rows it holds.
export const isMissing = i => Number(i.qty) < Number(i.min ?? i.min_qty);
export const cartQty = i => Math.max(0, Number(i.baseline ?? i.baseline_qty) - Number(i.qty));
export const cartOf = items => items.filter(isMissing).map(i => ({ ...i, buy: cartQty(i) }));

const int = (v, { min = 0, max = 100000, what = 'הערך' } = {}) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new InventoryError('bad_number', `${what} חייב להיות מספר שלם בין ${min} ל־${max}`);
  return n;
};

// The state the app renders; `missing` is computed here so the client keeps its field.
export const readItems = sql => sql`
  select id, name, min_qty as min, baseline_qty as baseline, qty, unit, level, category,
         qty < min_qty as missing, unit_weight_g as "unitWeightG"
  from items order by sort_order, name`;

// The − / + stepper on a check list. Returns the row's level (for the
// "last checked" stamp) or null when the id is unknown.
export async function count(sql, id, delta) {
  const d = Number(delta) > 0 ? 1 : -1;
  const [row] = await sql`update items set qty = greatest(0, qty + ${d}), updated_at = now()
                          where id = ${id} returning level`;
  return row?.level ?? null;
}

// "I bought N": the count grows by what came home, whatever the list asked for.
export async function purchase(sql, id, amount) {
  const n = int(amount, { what: 'הכמות שנקנתה' });
  const [row] = await sql`update items set qty = qty + ${n}, updated_at = now() where id = ${id} returning id`;
  if (!row) throw new InventoryError('unknown_item', 'הפריט כבר לא ברשימה', 404);
  return n;
}

// "Bought everything": one transaction for the whole cart. A row the user
// left at its default only applies while its item is still on the list, so
// two people confirming the same cart don't add it twice; an amount someone
// typed applies regardless. Returns how many rows changed.
export async function purchaseMany(sql, rows) {
  if (!Array.isArray(rows) || !rows.length) return 0;
  const clean = rows.map(r => ({ id: String(r?.id || ''), amount: int(r?.amount, { what: 'הכמות שנקנתה' }), edited: Boolean(r?.edited) }));
  if (clean.some(r => !r.id)) throw new InventoryError('bad_item', 'שורה בלי פריט');
  let applied = 0;
  await sql.begin(async tx => {
    for (const r of clean) {
      if (r.amount === 0 && !r.edited) continue;
      const done = await tx`update items set qty = qty + ${r.amount}, updated_at = now()
                            where id = ${r.id} and (${r.edited} or qty < min_qty) returning id`;
      applied += done.length;
    }
  });
  return applied;
}

// Several counts at once, by signed amounts (negative = used up, positive =
// put back), never under zero; one transaction. Returns the levels touched.
export async function adjustMany(sql, rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const clean = rows.map(r => ({ id: String(r?.id || ''), amount: int(r?.amount, { min: -100000, what: 'הכמות' }) }));
  if (clean.some(r => !r.id)) throw new InventoryError('bad_item', 'שורה בלי פריט');
  const levels = new Set();
  await sql.begin(async tx => {
    for (const r of clean) {
      if (!r.amount) continue;
      const done = await tx`update items set qty = greatest(0, qty + ${r.amount}), updated_at = now() where id = ${r.id} returning level`;
      for (const d of done) levels.add(d.level);
    }
  });
  return [...levels];
}

// Threshold and baseline are set to absolute values. Either edit is refused
// when it would put the baseline under the threshold — the other value has
// to move first — and neither ever touches the count.
export async function setThreshold(sql, id, value) {
  const v = int(value, { min: 1, what: 'הסף' });
  const [item] = await sql`select baseline_qty from items where id = ${id}`;
  if (!item) throw new InventoryError('unknown_item', 'הפריט כבר לא ברשימה', 404);
  if (v > item.baseline_qty) {
    throw new InventoryError('threshold_above_baseline', `הסף לא יכול להיות גבוה מהבייסליין (${item.baseline_qty}) — קודם מעלים את הבייסליין`);
  }
  await sql`update items set min_qty = ${v}, updated_at = now() where id = ${id}`;
  return v;
}

export async function setBaseline(sql, id, value) {
  const v = int(value, { min: 1, what: 'הבייסליין' });
  const [item] = await sql`select min_qty from items where id = ${id}`;
  if (!item) throw new InventoryError('unknown_item', 'הפריט כבר לא ברשימה', 404);
  if (v < item.min_qty) {
    throw new InventoryError('baseline_below_threshold', `הבייסליין לא יכול לרדת מתחת לסף (${item.min_qty}) — קודם מורידים את הסף`);
  }
  await sql`update items set baseline_qty = ${v}, updated_at = now() where id = ${id}`;
  return v;
}
