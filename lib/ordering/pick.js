// Automatic pinning: search the chain for an item and pin the cheapest fit
// (lib/ordering/match.js), marking the pin `auto` so the next run refreshes it and
// the pin screen shows it can be overridden by hand.

import { pickCheapest, queriesFor } from './match.js';
import { defaultUnitWeight } from '../inventory/weights.js';

// Searches every spelling of the item's name, pools the results and picks
// the cheapest fit. Returns { product, considered, query } or null. Errors
// propagate.
export async function findCheapest(provider, item, delivery, { limit = 25 } = {}) {
  const queries = queriesFor(item.name);
  const seen = new Map();
  for (const q of queries) {
    for (const r of await provider.search(q, { limit, delivery })) {
      if (r?.productId && !seen.has(r.productId)) seen.set(r.productId, r);
    }
  }
  const picked = pickCheapest([...seen.values()], queries, { category: item.category });
  return picked ? { ...picked, query: queries[0] } : null;
}

// Saves an automatic pin for (provider, item). A manual pin is never
// overwritten. Returns the provider_products row shape, or null.
export async function autoPin(sql, provider, item, delivery, opts) {
  const found = await findCheapest(provider, item, delivery, opts);
  if (!found) return null;
  const { product, considered, query } = found;
  const soldBy = product.soldBy === 'weight' ? 'weight' : 'unit';
  const row = {
    provider: provider.id, item_id: item.item_id ?? item.id, product_id: String(product.productId),
    product_name: product.name.slice(0, 200), query, unit_price: product.price, sold_by: soldBy,
    weight_step_kg: soldBy === 'weight' ? (Number(product.weightStepKg) || 0.1) : null,
    meta: product.meta || {}, auto: true, considered,
  };
  await sql`insert into provider_products (provider, item_id, product_id, product_name, query, unit_price, sold_by, weight_step_kg, meta, auto, pinned_at)
            values (${row.provider}, ${row.item_id}, ${row.product_id}, ${row.product_name}, ${row.query}, ${row.unit_price},
                    ${row.sold_by}, ${row.weight_step_kg}, ${JSON.stringify(row.meta)}::jsonb, true, now())
            on conflict (provider, item_id) do update set
              product_id = excluded.product_id, product_name = excluded.product_name, query = excluded.query,
              unit_price = excluded.unit_price, sold_by = excluded.sold_by, weight_step_kg = excluded.weight_step_kg,
              meta = excluded.meta, auto = true, pinned_at = now()
            where provider_products.auto`;
  // A weight product needs a unit weight; take the table's, else the chain's own figure.
  if (soldBy === 'weight' && !(Number(item.unit_weight_g) > 0)) {
    const grams = defaultUnitWeight(item.name) || (Number(product.meta?.unitWeightKg) > 0 ? Math.round(Number(product.meta.unitWeightKg) * 1000) : null);
    if (grams) {
      await sql`update items set unit_weight_g = ${grams} where id = ${row.item_id} and unit_weight_g is null`;
      row.unit_weight_g = grams;
    }
  }
  return row;
}
