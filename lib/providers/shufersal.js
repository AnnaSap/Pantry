// Shufersal — https://www.shufersal.co.il/online
//
// SAP Hybris storefront. v1 works from the public catalog as a GUEST: it
// prices the list and reports it as a cart the household still puts together
// on the site. An account sign-in (and the site cart) is the next version.
//
// Verified with curl, 2026-09-26, no session needed:
//   GET https://www.shufersal.co.il/online/he/search/results?q=…&limit=N   (Accept: application/json)
//       → {results:[{code:"P_42411", name, price:{value}, sellingMethod:{code:BY_UNIT|BY_PACKAGE|BY_WEIGHT},
//          stock:{stockLevelStatus:{code:"inStock"}}, secondLevelCategory, unitDescription,
//          pricePerUnit:{value}, unitForComparison, weightIncrement (grams), sku, ean, brandName}],
//          pagination:{totalNumberOfResults}}
//       q may be words ("חלב 3%"), a sku ("42411") or a barcode (one hit).
//   For BY_WEIGHT products price.value is taken as the price per kg (the
//   listing says "מחיר לפי משקל"); weightIncrement (500 g) is the step.
//   POST …/cart/add without a session answers 405 — no anonymous cart.
//   Delivery is national; the fee isn't published without an account.

import { jsonFetch, money, ProviderError } from './http.js';

const ID = 'shufersal';
const SITE = 'https://www.shufersal.co.il';
const SEARCH = `${SITE}/online/he/search/results`;

export const GUEST_NOTE = 'תומחר מהקטלוג בלי התחברות: המחירים אמיתיים, דמי המשלוח לא ידועים, ואת העגלה צריך להרכיב באתר';

export function mapProduct(r) {
  const sell = r.sellingMethod?.code || 'BY_UNIT';
  const weighed = sell === 'BY_WEIGHT';
  const stepKg = Number(r.weightIncrement) > 0 ? Number(r.weightIncrement) / 1000 : 0.5;
  return {
    productId: String(r.code),
    name: String(r.name || '').replace(/\s+/g, ' ').trim(),
    price: money(r.price?.value),
    inStock: (r.stock?.stockLevelStatus?.code || 'inStock') === 'inStock' && r.purchasable !== false,
    soldBy: weighed ? 'weight' : 'unit',
    weightStepKg: weighed ? stepKg : null,
    meta: {
      sku: r.sku ?? null, ean: r.ean ?? null, brand: r.brandName ?? null,
      sellingMethod: sell, unitDescription: r.unitDescription ?? null,
      pricePerUnit: money(r.pricePerUnit?.value), unitForComparison: r.unitForComparison ?? null,
      categories: [r.secondLevelCategory].filter(Boolean),
    },
  };
}

async function search(q, limit, fetchFn) {
  const d = await jsonFetch(SEARCH, { query: { q, limit }, fetchFn, label: 'shufersal search' });
  return (d?.results || []).map(mapProduct);
}

export default {
  id: ID,
  name: 'שופרסל',
  site: SITE,
  guest: true,
  cartUrl: () => `${SITE}/online/he/cart`,

  async resolveDelivery(address) {
    return { branchId: 'online', branchName: 'שופרסל אונליין', areaId: null, deliveryFee: null, minOrder: null,
             note: address ? '' : 'לא הוגדרה כתובת משלוח' };
  },

  async search(q, { limit = 20, fetchFn } = {}) {
    return search(q, Math.min(50, limit), fetchFn);
  },

  async login(creds, delivery) {
    if (creds?.user && creds?.pass) throw new ProviderError(ID, 'התחברות לחשבון שופרסל — בגרסה הבאה', { code: 'not_implemented' });
    return { guest: true, token: null, userId: null, branchId: delivery?.branchId || 'online', branchName: delivery?.branchName || 'שופרסל אונליין', note: GUEST_NOTE };
  },

  // Guest: each line is priced from the catalog, looked up by sku (exact).
  async setCart(session, lines, { fetchFn } = {}) {
    if (session?.token) throw new ProviderError(ID, 'עגלה בחשבון שופרסל — בגרסה הבאה', { code: 'not_implemented' });
    const out = [];
    for (const l of lines) {
      const q = l.meta?.sku || l.meta?.ean || l.name || '';
      const hit = q ? (await search(String(q), 5, fetchFn)).find(p => p.productId === String(l.productId)) || null : null;
      const qty = Number(l.qty) || 1;
      out.push(hit
        ? { productId: hit.productId, name: hit.name, qty, unitPrice: hit.price, lineTotal: hit.price == null ? null : Math.round(hit.price * qty * 100) / 100, inStock: hit.inStock, note: hit.inStock ? '' : 'לא במלאי' }
        : { productId: String(l.productId), name: l.name || '', qty, unitPrice: null, lineTotal: null, inStock: false, note: 'לא נמצא בקטלוג' });
    }
    const subtotal = Math.round(out.reduce((s, l) => s + (l.inStock && l.lineTotal ? l.lineTotal : 0), 0) * 100) / 100;
    return { cartId: null, cartUrl: `${SITE}/online/he/cart`, subtotal, deliveryFee: null, discount: null, total: null, minOrder: null, lines: out, raw: { guest: true, catalogOnly: true } };
  },
};
