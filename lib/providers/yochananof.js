// Yochananof — https://yochananof.co.il
//
// A Magento 2 shop with an open GraphQL API. It allows guest carts, so this
// provider works without an account: it creates an anonymous cart at the
// store view serving the address and reads the prices the site computes.
// An account sign-in (and the household's own cart) is the next version.
//
// Verified with curl, 2026-09-26:
//   POST https://api.yochananof.co.il/graphql            header `store: <store_code>` (the
//        "default" view holds no products; every branch is its own view, e.g. s79 תל אביב)
//   { availableStores { store_code store_name } }         → 23 pick-up branches
//   { products(search:"חלב 3%", pageSize:N) { items { sku name stock_status by_kilo item_unit
//       price_range { minimum_price { final_price { value } } } categories { name } } } }
//   mutation { createEmptyCart }                          → a guest cart id
//   mutation { addProductsToCart(cartId, cartItems:[{sku, quantity}]) { cart { items { quantity
//       product { sku name by_kilo } prices { price { value } row_total { value } } }
//       prices { grand_total { value } } } user_errors { code message } } }
//   A by_kilo product takes its quantity in KILOGRAMS (0.5 → 0.5 × price/kg).
//   The delivery fee needs an address on the cart, which needs an account → unknown.
// The API sits behind a WAF; odd payloads get an "Unauthorized Request Blocked" HTML page.

import { jsonFetch, money, ProviderError } from './http.js';

const ID = 'yochananof';
const SITE = 'https://yochananof.co.il';
const GRAPHQL = 'https://api.yochananof.co.il/graphql';
const DEFAULT_STORE = 's79'; // תל אביב יד אליהו

export const GUEST_NOTE = 'עגלת אורח (בלי התחברות): המחירים אמיתיים, דמי המשלוח לא ידועים, וכדי להזמין צריך להתחבר באתר ולהוסיף את המוצרים';

const norm = s => String(s || '').replace(/[\s\-–"״]+/g, ' ').trim();
const fail = (message, extra) => new ProviderError(ID, message, extra);

async function gql(query, variables, store, fetchFn, label) {
  const d = await jsonFetch(GRAPHQL, {
    method: 'POST', body: { query, variables }, headers: { store: store || 'default' }, fetchFn, label: 'yochananof ' + label,
  });
  if (!d || typeof d !== 'object') throw fail(`${label}: תשובה לא צפויה מהאתר`);
  if (Array.isArray(d.errors) && d.errors.length && !d.data) throw fail(`${label}: ${d.errors.map(e => e.message).join('; ').slice(0, 200)}`);
  return d.data || {};
}

const PRODUCT_FIELDS = 'sku name stock_status by_kilo item_unit price_range { minimum_price { final_price { value } regular_price { value } } } categories { name }';

export function mapProduct(p, store) {
  const weighed = Number(p.by_kilo) === 1;
  return {
    productId: String(p.sku),
    name: String(p.name || '').replace(/\s+/g, ' ').trim(),
    price: money(p.price_range?.minimum_price?.final_price?.value),
    inStock: p.stock_status !== 'OUT_OF_STOCK',
    soldBy: weighed ? 'weight' : 'unit',
    weightStepKg: weighed ? 0.1 : null,
    meta: { store, unit: p.item_unit ?? null, categories: (p.categories || []).map(c => c?.name).filter(Boolean),
            regularPrice: money(p.price_range?.minimum_price?.regular_price?.value) },
  };
}

let storeList = null;
export async function stores({ fetchFn } = {}) {
  if (!storeList) {
    const d = await gql('{ availableStores { store_code store_name } }', undefined, 'default', fetchFn, 'stores');
    storeList = (d.availableStores || []).map(s => ({ code: s.store_code, name: norm(s.store_name) })).filter(s => s.code && s.code !== 'default');
  }
  return storeList;
}

export default {
  id: ID,
  name: 'יוחננוף',
  site: SITE,
  guest: true,
  cartUrl: () => `${SITE}/checkout/cart`,

  // The branch (store view) whose name carries the address's city.
  async resolveDelivery(address, session = null, { fetchFn } = {}) {
    const fallback = { branchId: DEFAULT_STORE, branchName: 'תל אביב יד אליהו', areaId: null, deliveryFee: null, minOrder: null, note: '' };
    if (!address) return { ...fallback, note: 'לא הוגדרה כתובת משלוח' };
    let list;
    try { list = await stores({ fetchFn }); } catch (e) { return { ...fallback, note: 'רשימת הסניפים לא נטענה: ' + e.message }; }
    const city = norm(address.city);
    const first = city.split(' ')[0];
    const hit = list.find(s => s.name.includes(city)) || list.find(s => first.length > 2 && s.name.includes(first));
    if (!hit) return { ...fallback, note: `לא נמצא סניף ב"${address.city}" — נעשה שימוש בסניף תל אביב` };
    return { ...fallback, branchId: hit.code, branchName: hit.name.replace(/\s*פיק אפ\s*$/, '') };
  },

  async search(q, { limit = 20, delivery, fetchFn } = {}) {
    const store = delivery?.branchId || DEFAULT_STORE;
    const d = await gql(`query ($q: String!, $n: Int!) { products(search: $q, pageSize: $n) { items { ${PRODUCT_FIELDS} } } }`,
      { q, n: Math.min(50, limit) }, store, fetchFn, 'search');
    return (d.products?.items || []).map(p => mapProduct(p, store));
  },

  async login(creds, delivery) {
    if (creds?.user && creds?.pass) throw fail('התחברות לחשבון יוחננוף — בגרסה הבאה', { code: 'not_implemented' });
    return { guest: true, token: null, userId: null, branchId: delivery?.branchId || DEFAULT_STORE, branchName: delivery?.branchName || null, note: GUEST_NOTE };
  },

  // A fresh guest cart with every line, priced by the site.
  async setCart(session, lines, { fetchFn } = {}) {
    if (session?.token) throw fail('עגלה בחשבון יוחננוף — בגרסה הבאה', { code: 'not_implemented' });
    const store = session?.branchId || DEFAULT_STORE;
    const created = await gql('mutation { createEmptyCart }', undefined, store, fetchFn, 'create cart');
    const cartId = created.createEmptyCart;
    if (!cartId) throw fail('האתר לא פתח עגלת אורח');
    const cartItems = lines.map(l => ({ sku: String(l.productId), quantity: Number(l.qty) || 1 }));
    const d = await gql(`mutation ($cartId: String!, $items: [CartItemInput!]!) {
      addProductsToCart(cartId: $cartId, cartItems: $items) {
        cart { items { quantity product { sku name by_kilo } prices { price { value } row_total { value } } }
               prices { subtotal_excluding_tax { value } grand_total { value } } }
        user_errors { code message } } }`, { cartId, items: cartItems }, store, fetchFn, 'add to cart');
    const res = d.addProductsToCart || {};
    const errors = res.user_errors || [];
    const out = (res.cart?.items || []).map(i => ({
      productId: String(i.product?.sku ?? ''), name: String(i.product?.name || '').trim(),
      qty: Number(i.quantity) || 0, unitPrice: money(i.prices?.price?.value), lineTotal: money(i.prices?.row_total?.value),
      inStock: true, note: '',
    }));
    for (const l of lines) {
      if (out.some(o => o.productId === String(l.productId))) continue;
      const err = errors.find(e => String(e.message || '').includes(String(l.productId)));
      out.push({ productId: String(l.productId), name: l.name || '', qty: Number(l.qty) || 1, unitPrice: null, lineTotal: null, inStock: false,
                 note: err ? (err.code === 'INSUFFICIENT_STOCK' || /stock|quantity/i.test(err.message) ? 'לא במלאי' : 'המוצר לא נמצא') : 'לא נכנס לעגלה' });
    }
    return {
      cartId: String(cartId), cartUrl: `${SITE}/checkout/cart`,
      subtotal: money(res.cart?.prices?.subtotal_excluding_tax?.value ?? res.cart?.prices?.grand_total?.value),
      deliveryFee: null, discount: null, total: null, minOrder: null, lines: out,
      raw: { guest: true, store, errors: errors.map(e => e.code) },
    };
  },
};
