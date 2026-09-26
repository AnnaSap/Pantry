import { sql } from '../lib/core/db.js';
import { authConfigured, authorize } from '../lib/core/auth.js';
import { cleanName } from '../lib/inventory/catalog.js';
import { providerById, providerSummary } from '../lib/providers/index.js';
import { deliveryAddress } from '../lib/core/delivery.js';
import { defaultUnitWeight } from '../lib/inventory/weights.js';
import { autoPin } from '../lib/ordering/pick.js';

// The pin screen: which product each pantry item is at each provider.
//   GET  /api/products?pins=1                      every pin, keyed "provider:item_id"
//   GET  /api/products?probe=1                     can this server reach each chain? (a one-item
//                                                  search per chain, no account involved)
//   GET  /api/products?provider=tivtaam&q=חלב 3%   the provider's catalog (no account needed)
//   POST {action:'pin', provider, item_id, product:{productId,name,price,soldBy,weightStepKg,meta}, query, grams}
//   POST {action:'unpin', provider, item_id}
//   POST {action:'suggest', provider}                pin the cheapest fit for every
//                                                    shopping-list item without a hand pin

// The branch that serves the household's address, looked up once per instance.
const deliveries = new Map();
async function deliveryFor(p) {
  if (!deliveries.has(p.id)) deliveries.set(p.id, p.resolveDelivery(deliveryAddress()).catch(() => null));
  return deliveries.get(p.id);
}

async function pins() {
  const rows = await sql`select provider, item_id, product_id, product_name, query, unit_price, sold_by, weight_step_kg, meta, auto, pinned_at
                         from provider_products`;
  const out = {};
  for (const r of rows) out[`${r.provider}:${r.item_id}`] = { ...r, unit_price: r.unit_price == null ? null : Number(r.unit_price), weight_step_kg: r.weight_step_kg == null ? null : Number(r.weight_step_kg) };
  return out;
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (!process.env.POSTGRES_URL) return res.status(500).json({ error: 'POSTGRES_URL is not set' });
  if (!authConfigured) return res.status(500).json({ error: 'Supabase auth env vars are not set' });
  const auth = await authorize(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.message });

  try {
    if (req.method === 'GET') {
      if (req.query?.pins) return res.status(200).json({ pins: await pins(), providers: providerSummary() });
      if (req.query?.probe) {
        const results = await Promise.all(providerSummary().filter(p => p.enabled).map(async s => {
          const p = providerById(s.id);
          const t0 = Date.now();
          try {
            const delivery = await deliveryFor(p);
            const found = await p.search('חלב', { limit: 3, delivery });
            return { id: p.id, name: p.name, ok: true, ms: Date.now() - t0, branch: delivery?.branchName || null, sample: found[0]?.name || null, results: found.length };
          } catch (e) {
            return { id: p.id, name: p.name, ok: false, ms: Date.now() - t0, blocked: e.code === 'blocked', error: String(e.message).slice(0, 200) };
          }
        }));
        return res.status(200).json({ region: process.env.VERCEL_REGION || null, results });
      }
      const p = providerById(String(req.query?.provider || ''));
      if (!p) return res.status(400).json({ error: 'unknown provider' });
      const q = cleanName(req.query?.q);
      if (!q) return res.status(400).json({ error: 'empty query' });
      const limit = Math.min(40, Math.max(1, Number(req.query?.limit) || 20));
      const delivery = await deliveryFor(p);
      const products = await p.search(q, { limit, delivery });
      return res.status(200).json({ provider: p.id, branch: delivery?.branchName || null, products });
    }

    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, POST');
      return res.status(405).json({ error: 'method not allowed' });
    }
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const p = providerById(String(body.provider || ''));
    if (!p) return res.status(400).json({ error: 'unknown provider' });

    if (body.action === 'suggest') {
      const delivery = await deliveryFor(p);
      const list = await sql`select i.id, i.name, i.category, i.unit_weight_g from items i
                             left join provider_products pp on pp.item_id = i.id and pp.provider = ${p.id}
                             where i.missing and (pp.item_id is null or pp.auto) order by i.sort_order`;
      const picked = [], missed = [];
      for (const it of list) {
        try { (await autoPin(sql, p, it, delivery) ? picked : missed).push(it.name); }
        catch (e) { console.error('suggest', p.id, it.name, e.message); missed.push(it.name); }
      }
      return res.status(200).json({ pins: await pins(), picked, missed });
    }

    const [item] = await sql`select id, name, unit_weight_g from items where id = ${String(body.item_id || '')}`;
    if (!item) return res.status(404).json({ error: 'unknown item' });

    if (body.action === 'pin') {
      const pr = body.product || {};
      if (!pr.productId || !pr.name) return res.status(400).json({ error: 'product needs productId and name' });
      const soldBy = pr.soldBy === 'weight' ? 'weight' : 'unit';
      await sql`insert into provider_products (provider, item_id, product_id, product_name, query, unit_price, sold_by, weight_step_kg, meta, auto, pinned_at)
                values (${p.id}, ${item.id}, ${String(pr.productId)}, ${cleanName(pr.name).slice(0, 200) || String(pr.productId)},
                        ${cleanName(body.query || '')}, ${pr.price ?? null}, ${soldBy}, ${soldBy === 'weight' ? (Number(pr.weightStepKg) || 0.1) : null},
                        ${JSON.stringify(pr.meta || {})}::jsonb, false, now())
                on conflict (provider, item_id) do update set
                  product_id = excluded.product_id, product_name = excluded.product_name, query = excluded.query,
                  unit_price = excluded.unit_price, sold_by = excluded.sold_by, weight_step_kg = excluded.weight_step_kg,
                  meta = excluded.meta, auto = false, pinned_at = now()`;
      // A weight product needs to know how much one pantry unit weighs. The
      // caller may send grams; otherwise the table default, then the
      // provider's own average unit weight, fill it in.
      if (soldBy === 'weight' && !item.unit_weight_g) {
        const grams = Number(body.grams) || defaultUnitWeight(item.name) ||
          (Number(pr.meta?.unitWeightKg) > 0 ? Math.round(Number(pr.meta.unitWeightKg) * 1000) : null);
        if (grams) await sql`update items set unit_weight_g = ${grams} where id = ${item.id} and unit_weight_g is null`;
      } else if (Number(body.grams) > 0) {
        await sql`update items set unit_weight_g = ${Math.round(Number(body.grams))} where id = ${item.id}`;
      }
    } else if (body.action === 'unpin') {
      await sql`delete from provider_products where provider = ${p.id} and item_id = ${item.id}`;
    } else {
      return res.status(400).json({ error: 'unknown action' });
    }
    const [fresh] = await sql`select unit_weight_g from items where id = ${item.id}`;
    return res.status(200).json({ pins: await pins(), unitWeightG: fresh?.unit_weight_g ?? null });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: err.provider ? err.message : 'products failed' });
  }
}
