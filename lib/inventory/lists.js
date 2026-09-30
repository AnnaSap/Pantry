import { sql } from '../core/db.js';

// What an order actually buys. A run is triggered by the shopping list
// (items under their threshold), but once an order is being made, every
// item that is under its baseline joins it too, topped up to the baseline —
// those carry `topup: true`. With nothing on the shopping list there is no
// order, however many items sit under their baseline.
export async function orderList(db = sql) {
  const rows = await db`
    select id as item_id, name, unit, category, level, unit_weight_g, pack_size, qty < min_qty as missing,
           (baseline_qty - qty)::int as qty
    from items where qty < baseline_qty order by sort_order, name`;
  if (!rows.some(r => r.missing)) return [];
  return rows.map(({ missing, ...r }) => ({ ...r, topup: !missing }));
}
