// Rami Levy — https://www.rami-levy.co.il
//
// Signing in needs an SMS/email code (www-api.rami-levy.co.il/api/v2/site/
// auth/login + OTP), which the next version will receive from the phone. Until
// then this provider works as a GUEST from the public catalog: it prices the
// list at the store serving the address and reports it as a cart the
// household still has to put together on the site. No cart is created there.
//
// Verified with curl, 2026-09-26:
//   POST https://www.rami-levy.co.il/api/catalog {q, store, aggs:1}   no session needed
//        → {q, total, data:[{id, name, barcode, price:{price}, department:{name}, group:{name},
//           prop:{by_kilo}, available_in:[storeIds], unit, multiplication}]}
//        q may be several words ("חלב 3%") or a barcode (exactly one hit).
//   GET  https://www.rami-levy.co.il/api/stores → {stores:{data:[{name, city, street,
//        internet_store_id, delivery}]}}; internet_store_id is the `store` the catalog takes.
// For v2: POST https://www.rami-levy.co.il/api/v2/cart {store, isClub:0, supplyAt,
// items:{productId: qty}, meta:null} with Authorization: Bearer <token> and
// ecomtoken headers; the response carries a delivery-fee line (is_delivery).
// The site sits behind Cloudflare, which may reject Vercel's foreign IPs —
// hence PROVIDER_RAMILEVY_RUNNER=external.

import { jsonFetch, money, ProviderError } from './http.js';

const ID = 'ramilevy';
const SITE = 'https://www.rami-levy.co.il';
const CATALOG = `${SITE}/api/catalog`;
const STORES = `${SITE}/api/stores`;
const DEFAULT_STORE = 331;

export const GUEST_NOTE = 'תומחר מהקטלוג בלי התחברות (דורש קוד SMS): המחירים אמיתיים, דמי המשלוח לא ידועים, ואת העגלה צריך להרכיב באתר';

const needs2fa = () => new ProviderError(ID, 'רמי לוי דורש אימות SMS להתחברות — נתמך בגרסה הבאה', { code: 'needs_2fa' });
const norm = s => String(s || '').replace(/[\s\-–]+/g, ' ').trim();

export function mapProduct(p, store) {
  const unit = String(p.unit || '');
  const weighed = p.prop?.by_kilo === 1 || /ק["״]?ג|קילו|\bkg\b/i.test(unit);
  return {
    productId: String(p.id),
    name: String(p.name || '').replace(/\s+/g, ' ').trim(),
    price: money(p.price?.price),
    inStock: Array.isArray(p.available_in) && p.available_in.length ? p.available_in.includes(Number(store)) : true,
    soldBy: weighed ? 'weight' : 'unit',
    weightStepKg: weighed ? 0.1 : null,
    meta: {
      barcode: p.barcode ?? null, department: p.department?.name ?? null,
      group: (typeof p.group === 'object' ? p.group?.name : p.group) ?? null,
      unit: unit || null, multiplication: p.multiplication ?? null, store: Number(store),
    },
  };
}

let storeList = null;
export async function stores({ fetchFn } = {}) {
  if (!storeList) {
    const d = await jsonFetch(STORES, { fetchFn, label: 'rami levy stores' });
    storeList = (d?.stores?.data || []).filter(s => s && !s.__soft_deleted).map(s => ({
      id: Number(s.internet_store_id) || null, name: norm(s.name), city: norm(s.city), street: norm(s.street), delivery: Boolean(s.delivery),
    }));
  }
  return storeList;
}

async function catalog(q, store, fetchFn) {
  const d = await jsonFetch(CATALOG, { method: 'POST', body: { q: String(q), store: String(store), aggs: 1 }, fetchFn, label: 'rami levy catalog' });
  return d?.data || [];
}

export default {
  id: ID,
  name: 'רמי לוי',
  site: SITE,
  guest: true,
  cartUrl: () => `${SITE}/he/cart`,

  // A store in the address's city that delivers, else the default store.
  async resolveDelivery(address, session = null, { fetchFn } = {}) {
    const fallback = { branchId: String(DEFAULT_STORE), branchName: `סניף ${DEFAULT_STORE}`, areaId: null, deliveryFee: null, minOrder: null, note: '' };
    if (!address) return { ...fallback, note: 'לא הוגדרה כתובת משלוח' };
    let list;
    try { list = await stores({ fetchFn }); } catch (e) { return { ...fallback, note: 'רשימת הסניפים לא נטענה: ' + e.message }; }
    const city = norm(address.city);
    const inCity = list.filter(s => s.id && (s.city === city || s.city.startsWith(city) || city.startsWith(s.city.split(' ')[0]) && s.city.split(' ')[0].length > 2));
    const pick = inCity.find(s => s.delivery) || inCity[0];
    if (!pick) return { ...fallback, note: `לא נמצא סניף ב"${address.city}" — נעשה שימוש בסניף ברירת המחדל` };
    // The public list's delivery flag is set on one store only, so it can't
    // decide anything; a store in the city is the best proxy for the catalog.
    return { ...fallback, branchId: String(pick.id), branchName: pick.name, note: '' };
  },

  async search(q, { limit = 20, delivery, fetchFn } = {}) {
    const store = delivery?.branchId || DEFAULT_STORE;
    return (await catalog(q, store, fetchFn)).slice(0, limit).map(p => mapProduct(p, store));
  },

  async login(creds, delivery) {
    if (creds?.user && creds?.pass) throw needs2fa();
    return { guest: true, token: null, userId: null, branchId: delivery?.branchId || String(DEFAULT_STORE), branchName: delivery?.branchName || null, note: GUEST_NOTE };
  },

  // Guest: no cart on the site — each line is priced from the catalog (by
  // barcode when the pin has one, else by the product's name).
  async setCart(session, lines, { fetchFn } = {}) {
    if (session?.token) throw needs2fa();
    const store = session?.branchId || DEFAULT_STORE;
    const out = [];
    for (const l of lines) {
      const q = l.meta?.barcode || l.name || '';
      let hit = null;
      if (q) hit = (await catalog(q, store, fetchFn)).map(p => mapProduct(p, store)).find(p => p.productId === String(l.productId)) || null;
      const qty = Number(l.qty) || 1;
      out.push(hit
        ? { productId: hit.productId, name: hit.name, qty, unitPrice: hit.price, lineTotal: hit.price == null ? null : Math.round(hit.price * qty * 100) / 100, inStock: hit.inStock, note: hit.inStock ? '' : 'לא זמין בסניף' }
        : { productId: String(l.productId), name: l.name || '', qty, unitPrice: null, lineTotal: null, inStock: false, note: 'לא נמצא בקטלוג' });
    }
    const subtotal = Math.round(out.reduce((s, l) => s + (l.inStock && l.lineTotal ? l.lineTotal : 0), 0) * 100) / 100;
    return { cartId: null, cartUrl: `${SITE}/he/cart`, subtotal, deliveryFee: null, discount: null, total: null, minOrder: null, lines: out, raw: { guest: true, catalogOnly: true, store: Number(store) } };
  },
};
