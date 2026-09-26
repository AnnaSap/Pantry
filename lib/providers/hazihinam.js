// Hatzi Hinam — https://shop.hazi-hinam.co.il
//
// An Angular shop over a JSON API at https://shop.hazi-hinam.co.il/proxy/api/.
// `general/init` hands out an ANONYMOUS bearer token, and that token owns a
// guest cart on the server, so this provider works without an account: it
// builds a guest cart, and the site's cart summary reports the delivery fee
// and the minimum order. An account sign-in is the next version.
//
// Verified with curl, 2026-09-26 (Authorization: Bearer <AnonymousToken>):
//   GET  general/init                              → {Results:{AnonymousToken:{access_token, expires_in}}}
//   POST item/getItemsBySearch {Paging:{Page,PageSize}, Object:{SearchPhrase, SearchPhrases:null, ItemGroupping:0}}
//        → {Results:{Items:[{Id, BarKod, Name, Price_NET, Price_Regular, PricePerUnit, IsShakil, IsInStock,
//           CategoryName, SubCategoryName, ItemQuantityTypes:{Types:[{Type:1 unit | 2 kg, Interval}]}}]}}
//        A weighable item lists Type 2 (kg, 0.5 step) and sometimes Type 1 (units).
//   POST item/addItemToCart {Object:{ItemId, Quantity, Type, IsCalculateCart:true}}   (every POST body
//        is wrapped in "Object"; Quantity is kg for Type 2)
//   GET  item/getItemsInCart?SortBy=-1&IsDescending=false
//        → {Results:{CartItemsCount, CartItems:{Items:[item + Cart:{Quantity, ItemQuantityType}], Categories}}}
//   GET  order/cartSummary → {Results:{CartSummary:{Price_NET_TOTAL, Price_Shipping, Minimum_Cart_Price_NET, Price_Order_Total}}}
//   GET  distribution/getCities, distribution/getStores  (delivery areas need an account address)

import { jsonFetch, money, ProviderError } from './http.js';

const ID = 'hazihinam';
const SITE = 'https://shop.hazi-hinam.co.il';
const API = `${SITE}/proxy/api`;
const UNIT = 1, WEIGHT = 2;

export const GUEST_NOTE = 'עגלת אורח (בלי התחברות): המחירים ודמי המשלוח מהאתר, אבל כדי להזמין צריך להתחבר באתר ולהוסיף את המוצרים';

const fail = (message, extra) => new ProviderError(ID, message, extra);

let anon = null; // { token, until }
async function anonymousToken(fetchFn) {
  if (anon && anon.until > Date.now()) return anon.token;
  const d = await jsonFetch(`${API}/general/init`, { fetchFn, label: 'hazi hinam init' });
  const t = d?.Results?.AnonymousToken;
  if (!t?.access_token) throw fail('האתר לא נתן אסימון אורח');
  anon = { token: t.access_token, until: Date.now() + Math.max(60, (Number(t.expires_in) || 3600) - 300) * 1000 };
  return anon.token;
}

async function call(path, { token, method = 'GET', body, query, fetchFn, label }) {
  const d = await jsonFetch(`${API}/${path}`, { method, body, query, headers: { authorization: `Bearer ${token}` }, fetchFn, label: 'hazi hinam ' + label });
  if (d && d.IsOK === false) throw fail(`${label}: ${d.ErrorResponse?.ErrorDescription || 'שגיאה מהאתר'}`);
  return d?.Results ?? d;
}

export function mapProduct(it) {
  const types = it.ItemQuantityTypes?.Types || [];
  const byWeight = Boolean(it.IsShakil) && types.some(t => t.Type === WEIGHT);
  const weightType = types.find(t => t.Type === WEIGHT);
  return {
    productId: String(it.Id),
    name: String(it.Name || '').replace(/\s+/g, ' ').trim(),
    price: money(it.Price_NET ?? it.Price_Regular),
    inStock: it.IsInStock !== false,
    soldBy: byWeight ? 'weight' : 'unit',
    weightStepKg: byWeight ? (Number(weightType?.Interval) > 0 ? Number(weightType.Interval) : 0.5) : null,
    meta: {
      barcode: it.BarKod ?? null, category: it.CategoryName ?? null, subCategory: it.SubCategoryName ?? null,
      categories: [it.CategoryName, it.SubCategoryName].filter(Boolean),
      pricePerUnit: money(it.PricePerUnit), pricePerUnitDesc: it.PricePerUnitDesc ?? null,
      unitSize: it.UnitSize ?? null, unitSizeDesc: it.UnitSizeDesc ?? null,
    },
  };
}

export default {
  id: ID,
  name: 'חצי חינם',
  site: SITE,
  guest: true,
  cartUrl: () => `${SITE}/cart`,

  async resolveDelivery(address) {
    return { branchId: 'online', branchName: 'חצי חינם אונליין', areaId: null, deliveryFee: null, minOrder: null,
             note: address ? '' : 'לא הוגדרה כתובת משלוח' };
  },

  async search(q, { limit = 20, fetchFn } = {}) {
    const token = await anonymousToken(fetchFn);
    const r = await call('item/getItemsBySearch', {
      token, method: 'POST', fetchFn, label: 'search',
      body: { Paging: { Page: 1, PageSize: Math.min(50, limit) }, Object: { SearchPhrase: q, SearchPhrases: null, ItemGroupping: 0 } },
    });
    return (r?.Items || []).map(mapProduct);
  },

  async login(creds, delivery, { fetchFn } = {}) {
    if (creds?.user && creds?.pass) throw fail('התחברות לחשבון חצי חינם — בגרסה הבאה', { code: 'not_implemented' });
    // A fresh anonymous token = a fresh, empty guest cart.
    anon = null;
    const token = await anonymousToken(fetchFn);
    return { guest: true, token: null, anonToken: token, userId: null, branchId: 'online', branchName: delivery?.branchName || 'חצי חינם אונליין', note: GUEST_NOTE };
  },

  async setCart(session, lines, { fetchFn } = {}) {
    if (session?.token) throw fail('עגלה בחשבון חצי חינם — בגרסה הבאה', { code: 'not_implemented' });
    const token = session?.anonToken || await anonymousToken(fetchFn);
    const failed = new Map();
    for (const l of lines) {
      try {
        await call('item/addItemToCart', {
          token, method: 'POST', fetchFn, label: 'add to cart',
          body: { Object: { ItemId: Number(l.productId), Quantity: Number(l.qty) || 1, Type: l.soldBy === 'weight' ? WEIGHT : UNIT, IsCalculateCart: true } },
        });
      } catch (e) {
        failed.set(String(l.productId), e.message.replace(/^add to cart: /, ''));
      }
    }
    const inCart = await call('item/getItemsInCart', { token, query: { SortBy: -1, IsDescending: false }, fetchFn, label: 'read cart' });
    const ci = inCart?.CartItems;
    const items = Array.isArray(ci) ? ci : (ci?.Items || inCart?.Items || []);
    const summary = (await call('order/cartSummary', { token, fetchFn, label: 'cart summary' }).catch(() => null))?.CartSummary || null;

    const out = items.map(it => {
      const p = mapProduct(it);
      const c = it.Cart || {};
      const qty = Number(c.Quantity ?? c.Amount ?? 0) || 0;
      const lineTotal = money(c.Price_NET_TOTAL ?? c.TotalPrice ?? c.Price ?? (p.price != null ? p.price * qty : null));
      return { productId: p.productId, name: p.name, qty, unitPrice: p.price, lineTotal, inStock: p.inStock, note: '' };
    });
    for (const l of lines) {
      if (out.some(o => o.productId === String(l.productId))) continue;
      out.push({ productId: String(l.productId), name: l.name || '', qty: Number(l.qty) || 1, unitPrice: null, lineTotal: null, inStock: false,
                 note: failed.get(String(l.productId)) || 'לא נכנס לעגלה' });
    }
    return {
      cartId: null, cartUrl: `${SITE}/cart`,
      subtotal: money(summary?.Price_NET_TOTAL ?? out.reduce((s, o) => s + (o.lineTotal || 0), 0)),
      deliveryFee: money(summary?.Price_Shipping), discount: money(summary?.Price_Savings) || null,
      total: money(summary?.Price_Order_Total), minOrder: money(summary?.Minimum_Cart_Price_NET),
      lines: out, raw: { guest: true, summary },
    };
  },
};
