// Hatzi Hinam — https://shop.hazi-hinam.co.il
//
// An Angular shop over a JSON API at https://shop.hazi-hinam.co.il/proxy/api/.
// `general/init` hands out an ANONYMOUS bearer token, and that token owns a
// guest cart on the server, so this provider works without an account: it
// builds a guest cart, and the site's cart summary reports the delivery fee
// and the minimum order. With an account it signs in and the same calls,
// made with the account's token, fill the household's own cart.
//
// Verified with curl, 2026-09-26 (Authorization: Bearer <AnonymousToken>):
//   GET  general/init                              → {Results:{AnonymousToken:{access_token, expires_in (48 h)}}}
//   POST item/getItemsBySearch {Paging:{Page,PageSize}, Object:{SearchPhrase, SearchPhrases:null, ItemGroupping:0}}
//        → {Results:{Items:[{Id, BarKod, Name, Price_NET, Price_Regular, PricePerUnit, IsShakil, IsInStock,
//           CategoryName, SubCategoryName, ItemQuantityTypes:{Types:[{Type:1 unit | 2 kg, Interval}]}}]}}
//        A weighable item lists Type 2 (kg, 0.5 step) and sometimes Type 1 (units).
//   POST item/addItemToCart {Object:{ItemId, Quantity, Type, IsCalculateCart:true}}   (every POST body
//        is wrapped in "Object"; Quantity is kg for Type 2; Quantity 0 removes the line)
//   GET  item/getItemsInCart?SortBy=-1&IsDescending=false
//        → {Results:{CartItemsCount, CartItems:{Items:[item + Cart:{Quantity, ItemQuantityType}], Categories}}}
//   GET  order/cartSummary → {Results:{CartSummary:{Price_NET_TOTAL, Price_Shipping, Minimum_Cart_Price_NET, Price_Order_Total}}}
//        (takes no address: the site decides the fee from the account's saved address / store)
//   GET  user/info → {Results:{UserInfo: null for a guest | {…} for an account, IsCart, IsAnonymousCart}}
//   GET  distribution/getCities, distribution/getStores  (delivery areas need an account address)
//   Account-only calls answer 403 with an empty body to a guest (order/checkout, Address/get).
//
// Sign-in, read from the site's bundle (main.js module 4016) and probed once with
// bogus credentials (→ HTTP 400 {"error":"אחד הפרטים שהכנסתם שגוי…"}); not yet
// exercised with a real account:
//   POST https://shop.hazi-hinam.co.il/proxy/Login   (NOT under /api, body NOT wrapped in Object)
//        {grant_type:"password", userName:<id number or email>, password, captchaToken, client_id:1}
//        → {access_token, expires_in}   |   400 {error:"<Hebrew>"}
//        The token is the same kind of bearer as the anonymous one. The site's form attaches
//        a reCAPTCHA v2 token; the app sends captchaToken empty (as it does for Tiv Taam) and
//        relays the site's answer if it refuses — it never works around a captcha.
//   DELETE item/removeItemsInCart       empties the account's cart (the run rebuilds it from the list)
//   PUT    item/mergeCartItems/{1|2}    what the site does after login (keep account cart | take guest cart); not needed here
//   The household approves the order at https://shop.hazi-hinam.co.il/checkout/cart.

import { jsonFetch, money, ProviderError } from './http.js';

const ID = 'hazihinam';
const SITE = 'https://shop.hazi-hinam.co.il';
const API = `${SITE}/proxy/api`;
const CART_URL = `${SITE}/checkout/cart`;
const UNIT = 1, WEIGHT = 2;

export const GUEST_NOTE = 'עגלת אורח (בלי התחברות): המחירים ודמי המשלוח מהאתר, אבל כדי להזמין צריך להתחבר באתר ולהוסיף את המוצרים';

const fail = (message, extra) => new ProviderError(ID, message, extra);

let anon = null; // { token, until }
async function anonymousToken(fetchFn) {
  if (anon && anon.until > Date.now()) return anon.token;
  const d = await jsonFetch(`${API}/general/init`, { fetchFn, label: 'hazi hinam init' });
  const t = d?.Results?.AnonymousToken;
  // Inside the browser (lib/ordering/browser.js) the site answers without a token: the
  // page's cookie is the session there, and calls go out with no bearer.
  if (d?.Results && t === null) return null;
  if (!t?.access_token) throw fail('האתר לא נתן אסימון אורח');
  anon = { token: t.access_token, until: Date.now() + Math.max(60, (Number(t.expires_in) || 3600) - 300) * 1000 };
  return anon.token;
}

async function call(path, { token, method = 'GET', body, query, fetchFn, label }) {
  const d = await jsonFetch(`${API}/${path}`, { method, body, query, headers: token ? { authorization: `Bearer ${token}` } : {}, fetchFn, label: 'hazi hinam ' + label });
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
  cartUrl: () => CART_URL,

  // The browser runner (lib/ordering/browser.js): in the browser the site's session is
  // a cookie (H_Authentication), not a bearer (seen 2026-09-26), so the calls
  // go out without one and user/info says whether it is an account.
  browser: {
    home: `${SITE}/`,
    async session({ fetchFn, delivery }) {
      const info = await call('user/info', { token: null, fetchFn, label: 'user info' });
      if (!info?.UserInfo) return null;
      return { branchId: 'online', branchName: delivery?.branchName || 'חצי חינם אונליין', guest: false, token: null, cookie: true, anonToken: null,
               userId: info.UserInfo.Id ?? info.UserInfo.CustomerId ?? null, hadCart: info.IsCart === true, note: '' };
    },
  },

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

  // Without credentials: a fresh anonymous token = a fresh, empty guest cart.
  // With them: the site's password login; the account's token then owns the
  // household's own cart.
  async login(creds, delivery, { fetchFn } = {}) {
    anon = null;
    const base = { branchId: 'online', branchName: delivery?.branchName || 'חצי חינם אונליין' };
    const anonTok = await anonymousToken(fetchFn);
    if (!(creds?.user && creds?.pass)) return { ...base, guest: true, token: null, anonToken: anonTok, userId: null, note: GUEST_NOTE };

    let d;
    try {
      d = await jsonFetch(`${SITE}/proxy/Login`, {
        method: 'POST', headers: { authorization: `Bearer ${anonTok}`, 'content-type': 'application/json; charset=utf-8' },
        body: { grant_type: 'password', userName: creds.user, password: creds.pass, captchaToken: '', client_id: 1 },
        fetchFn, label: 'hazi hinam login',
      });
    } catch (e) {
      if (e.code === 'blocked') throw e;
      const said = typeof e.data?.error === 'string' ? e.data.error : '';
      throw fail(said ? `ההתחברות לחצי חינם נדחתה: ${said}` : `ההתחברות לחצי חינם נכשלה: ${e.message}`, { status: e.status, cause: e });
    }
    const token = d?.access_token;
    if (!token) throw fail('ההתחברות לחצי חינם לא החזירה access_token' + (d?.error ? ': ' + d.error : ''), { code: 'login_shape' });

    // The token must belong to an account, not to another guest session.
    const info = await call('user/info', { token, fetchFn, label: 'user info' }).catch(() => null);
    if (info && !info.UserInfo) throw fail('ההתחברות לחצי חינם התקבלה אבל האתר לא מזהה חשבון (UserInfo ריק)', { code: 'login_shape' });
    return { ...base, guest: false, token, anonToken: null, userId: info?.UserInfo?.Id ?? info?.UserInfo?.CustomerId ?? null, hadCart: info?.IsCart === true, note: '' };
  },

  // Guest: the anonymous token's cart. Account: the account's cart, emptied
  // first so it holds exactly the list.
  async setCart(session, lines, { fetchFn } = {}) {
    // A browser session (`cookie`) sends no bearer: the page's cookie is the account.
    const token = session?.cookie ? null : (session?.token || session?.anonToken || await anonymousToken(fetchFn));
    const account = Boolean(session?.token || session?.cookie);
    let note = '';
    if (account) {
      try { await call('item/removeItemsInCart', { token, method: 'DELETE', fetchFn, label: 'clear cart' }); }
      catch (e) { note = 'ניקוי העגלה הקודמת נכשל: ' + e.message.slice(0, 120); }
    }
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
      cartId: null, cartUrl: CART_URL,
      subtotal: money(summary?.Price_NET_TOTAL ?? out.reduce((s, o) => s + (o.lineTotal || 0), 0)),
      deliveryFee: money(summary?.Price_Shipping), discount: money(summary?.Price_Savings) || null,
      total: money(summary?.Price_Order_Total), minOrder: money(summary?.Minimum_Cart_Price_NET),
      lines: out, note, raw: { guest: !account, summary },
    };
  },
};
