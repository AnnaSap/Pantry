// Yochananof — https://yochananof.co.il
//
// A Magento 2 shop with an open GraphQL API (introspection on). It allows
// guest carts, so the provider works without an account: an anonymous cart at
// the branch serving the address, priced by the site. With an account it
// signs in and fills the household's own cart instead (customerCart).
//
// Verified with curl, 2026-09-26:
//   POST https://api.yochananof.co.il/graphql            header `store: <store_code>` (the
//        "default" view holds no products; NO header means s82 חולון; every branch is its
//        own view, e.g. s79 תל אביב יד אליהו)
//   { availableStores { store_code store_name } }         → 23 pick-up branches
//   { products(search:"חלב 3%", pageSize:N) { items { sku name stock_status by_kilo item_unit
//       price_range { minimum_price { final_price { value } } } categories { name }
//       stock_item_config { qty_increments min_sale_qty } } } }   (produce: 0.5 kg steps)
//   mutation { createEmptyCart }                          → a guest cart id
//   mutation { addProductsToCart(cartId, cartItems:[{sku, quantity}]) { cart {…} user_errors { code message } } }
//   A by_kilo product takes its quantity in KILOGRAMS (0.5 → 0.5 × price/kg). Adding a sku
//   that is already in the cart ACCUMULATES; the add answer's row_total for a new line is 0
//   until the next call, so prices are read back with a fresh query.
//   updateCartItems(input:{cart_id, cart_items:[{cart_item_uid, quantity}]}), removeItemFromCart(input:{cart_id, cart_item_uid})
//   The site is pick-up only: setShippingMethodsOnCart(input:{cart_id, shipping_methods:[{carrier_code:"instore",
//   method_code:"pickup"}]}) on a non-empty cart makes the site attach the branch from the store header and
//   price the pick-up fee (15 ₪, free from 999 ₪; minimum order 250 ₪ on 2026-09-26); the cart also carries
//   pickup_price / pickup_price_free_threshold / minimum_order_amount before any method is set.
//   Errors come back HTTP 200 as errors[].extensions.category (graphql-authentication | graphql-authorization | graphql-input).
//   The cart page is https://yochananof.co.il/checkout (a Next.js app; /checkout/cart is 404).
//
// Sign-in, read from the site's bundles and probed once with bogus credentials
// (→ errors[0].message "פרטי התחברות שגויים…", category graphql-authentication); not yet exercised
// with a real account:
//   mutation { generateCustomerToken(email, password) { token rememberMeToken } }   (sent without a store header)
//   mutation { sendLoginOtpV2(mobileNumber) { success error nextSendAllowedAt } }   then
//   mutation { generateCustomerTokenOtp(mobileNumber, otp) { success error isTooManyAttempts result { token } } }  (6 digits)
//   later calls: Authorization: Bearer <token> (a JWT). { customer { email } } confirms the session;
//   { customerCart { id … } } is the account's cart ("The request is allowed for logged in customer" otherwise).
// The API sits behind a WAF; odd payloads get an "Unauthorized Request Blocked" HTML page.

import { jsonFetch, money, ProviderError } from './http.js';

const ID = 'yochananof';
const SITE = 'https://yochananof.co.il';
const GRAPHQL = 'https://api.yochananof.co.il/graphql';
const CART_URL = `${SITE}/checkout`;
const DEFAULT_STORE = 's79'; // תל אביב יד אליהו

export const GUEST_NOTE = 'עגלת אורח (בלי התחברות): המחירים ודמי האיסוף מהאתר, אבל כדי להזמין צריך להתחבר באתר ולהוסיף את המוצרים';

const norm = s => String(s || '').replace(/[\s\-–"״]+/g, ' ').trim();
const fail = (message, extra) => new ProviderError(ID, message, extra);
const auth = token => (token ? { authorization: `Bearer ${token}` } : {});

// One GraphQL call. `store` null = no store header (the login mutation).
async function gql(query, variables, store, fetchFn, label, { token, tolerate = false } = {}) {
  const headers = { ...(store ? { store } : {}), ...auth(token) };
  const d = await jsonFetch(GRAPHQL, { method: 'POST', body: { query, variables }, headers, fetchFn, label: 'yochananof ' + label });
  if (!d || typeof d !== 'object') throw fail(`${label}: תשובה לא צפויה מהאתר`);
  const errors = Array.isArray(d.errors) ? d.errors : [];
  if (errors.length && (!d.data || !tolerate)) {
    const first = errors[0] || {};
    throw fail(`${label}: ${errors.map(e => e.message).join('; ').slice(0, 200)}`, { code: first.extensions?.category || 'graphql' });
  }
  return d.data || {};
}

const PRODUCT_FIELDS = 'sku name stock_status by_kilo item_unit price_range { minimum_price { final_price { value } regular_price { value } } } categories { name } stock_item_config { qty_increments min_sale_qty }';

export function mapProduct(p, store) {
  const weighed = Number(p.by_kilo) === 1;
  const step = Number(p.stock_item_config?.qty_increments);
  return {
    productId: String(p.sku),
    name: String(p.name || '').replace(/\s+/g, ' ').trim(),
    price: money(p.price_range?.minimum_price?.final_price?.value),
    inStock: p.stock_status !== 'OUT_OF_STOCK',
    soldBy: weighed ? 'weight' : 'unit',
    weightStepKg: weighed ? (step > 0 ? step : 0.1) : null,
    meta: { store, unit: p.item_unit ?? null, categories: (p.categories || []).map(c => c?.name).filter(Boolean),
            regularPrice: money(p.price_range?.minimum_price?.regular_price?.value),
            minSaleQty: Number(p.stock_item_config?.min_sale_qty) || null },
  };
}

const branchName = name => name.replace(/\s*פיק ?אפ\s*$/, '');

// A branch named in the env: its store code, or every word of the name
// ("סניף" and dashes aside) found in the branch's name.
export function findBranch(list, wanted) {
  const code = wanted.trim().toLowerCase();
  const byCode = list.find(s => s.code.toLowerCase() === code);
  if (byCode) return byCode;
  const words = norm(wanted).split(' ').filter(w => w && w !== 'סניף');
  if (!words.length) return null;
  const has = s => words.every(w => norm(branchName(s.name)).split(' ').includes(w));
  return list.find(has) || null;
}

let storeList = null;
export async function stores({ fetchFn } = {}) {
  if (!storeList) {
    const d = await gql('{ availableStores { store_code store_name } }', undefined, 'default', fetchFn, 'stores');
    storeList = (d.availableStores || []).map(s => ({ code: s.store_code, name: norm(s.store_name) })).filter(s => s.code && s.code !== 'default');
  }
  return storeList;
}

// What the run needs from a cart, in one query.
const CART_FIELDS = `id total_quantity minimum_order_amount pickup_price pickup_price_free_threshold
  shipping_addresses { selected_shipping_method { carrier_code method_code amount { value } } }
  prices { subtotal_including_tax { value } grand_total { value } discounts { label amount { value } } }
  items { uid quantity product { sku name by_kilo stock_status } prices { price { value } row_total { value } } }`;

const readCart = (session, fetchFn) => session.token
  ? gql(`{ customerCart { ${CART_FIELDS} } }`, undefined, session.branchId, fetchFn, 'read cart', { token: session.token }).then(d => d.customerCart)
  : gql(`query ($id: String!) { cart(cart_id: $id) { ${CART_FIELDS} } }`, { id: session.cartId }, session.branchId, fetchFn, 'read cart').then(d => d.cart);

async function loginWithPassword(creds, fetchFn) {
  let d;
  try {
    d = await gql('mutation ($email: String!, $password: String!) { generateCustomerToken(email: $email, password: $password) { token } }',
      { email: creds.user, password: creds.pass }, null, fetchFn, 'login');
  } catch (e) {
    if (e.code === 'blocked') throw e;
    throw fail(e.code === 'graphql-authentication' ? `ההתחברות ליוחננוף נדחתה: ${e.message.replace(/^login: /, '')}` : `ההתחברות ליוחננוף נכשלה: ${e.message}`, { cause: e });
  }
  return d.generateCustomerToken?.token || null;
}

async function loginWithOtp(creds, otp, fetchFn) {
  if (!otp?.wait) throw fail('ההתחברות ליוחננוף עם קוד SMS צריכה את ממסר הקודים (OTP_SECRET)', { code: 'needs_2fa' });
  const since = new Date();
  const sent = await gql('mutation ($m: String!) { sendLoginOtpV2(mobileNumber: $m) { success error nextSendAllowedAt } }',
    { m: creds.phone }, null, fetchFn, 'send otp');
  const r = sent.sendLoginOtpV2 || {};
  if (r.success === false) throw fail(`יוחננוף לא שלח קוד: ${r.error || (r.nextSendAllowedAt ? 'יש להמתין עד ' + r.nextSendAllowedAt : 'סירוב')}`, { code: 'needs_2fa' });
  const code = await otp.wait(since);
  if (!code) throw fail('קוד ה-SMS מיוחננוף לא הגיע בזמן', { code: 'needs_2fa' });
  const d = await gql('mutation ($m: String!, $c: String!) { generateCustomerTokenOtp(mobileNumber: $m, otp: $c) { success error isTooManyAttempts result { token } } }',
    { m: creds.phone, c: code }, null, fetchFn, 'verify otp');
  const v = d.generateCustomerTokenOtp || {};
  if (!v.result?.token) throw fail(`יוחננוף לא קיבל את הקוד: ${v.error || (v.isTooManyAttempts ? 'יותר מדי ניסיונות' : 'קוד שגוי')}`, { code: 'needs_2fa' });
  return v.result.token;
}

export default {
  id: ID,
  name: 'יוחננוף',
  site: SITE,
  guest: true,
  otp: true, // a phone number + the SMS relay can stand in for a password
  fulfillment: 'pickup', // no home delivery: orders are collected at the branch
  cartUrl: () => CART_URL,

  // The browser runner (lib/ordering/browser.js): the signed-in site sends the
  // customer's token to the API; a guest sends none (seen 2026-09-26).
  browser: {
    home: `${SITE}/`,
    async session({ sniffed, fetchFn, delivery }, p) {
      const token = sniffed('authorization', /^api\.yochananof\.co\.il$/);
      return token ? p.login({ token }, delivery, { fetchFn }) : null;
    },
  },

  // The pick-up branch: PROVIDER_YOCHANANOF_BRANCH (a store code like s79 or
  // the branch's name) when set, else the one whose name carries the city.
  async resolveDelivery(address, session = null, { fetchFn, env = process.env } = {}) {
    const fallback = { branchId: DEFAULT_STORE, branchName: 'תל אביב יד אליהו', areaId: null, deliveryFee: null, minOrder: null, note: '' };
    const wanted = (env.PROVIDER_YOCHANANOF_BRANCH || '').trim();
    if (!address && !wanted) return { ...fallback, note: 'לא הוגדרה כתובת משלוח' };
    let list;
    try { list = await stores({ fetchFn }); } catch (e) { return { ...fallback, note: 'רשימת הסניפים לא נטענה: ' + e.message }; }
    const found = s => ({ ...fallback, branchId: s.code, branchName: branchName(s.name) });
    let missed = '';
    if (wanted) {
      const hit = findBranch(list, wanted);
      if (hit) return found(hit);
      missed = `הסניף "${wanted}" אינו נקודת איסוף באתר יוחננוף. `;
    }
    if (!address) return { ...fallback, note: missed + 'נעשה שימוש בסניף תל אביב יד אליהו' };
    const city = norm(address.city);
    const first = city.split(' ')[0];
    const hit = list.find(s => s.name.includes(city)) || list.find(s => first.length > 2 && s.name.includes(first));
    if (!hit) return { ...fallback, note: missed + `לא נמצא סניף ב"${address.city}" — נעשה שימוש בסניף תל אביב` };
    return { ...found(hit), note: missed ? missed + `נעשה שימוש בסניף ${branchName(hit.name)}` : '' };
  },

  async search(q, { limit = 20, delivery, fetchFn } = {}) {
    const store = delivery?.branchId || DEFAULT_STORE;
    const d = await gql(`query ($q: String!, $n: Int!) { products(search: $q, pageSize: $n) { items { ${PRODUCT_FIELDS} } } }`,
      { q, n: Math.min(50, limit) }, store, fetchFn, 'search');
    return (d.products?.items || []).map(p => mapProduct(p, store));
  },

  // A token from the signed-in browser, password (USER + PASS) or SMS code
  // (PHONE + the relay); without any, a guest.
  async login(creds, delivery, { fetchFn, otp } = {}) {
    const base = { branchId: delivery?.branchId || DEFAULT_STORE, branchName: delivery?.branchName || null, userId: null, cartId: null };
    const byPassword = Boolean(creds?.user && creds?.pass);
    const byPhone = Boolean(creds?.phone) && !byPassword;
    if (!creds?.token && !byPassword && !byPhone) return { ...base, guest: true, token: null, note: GUEST_NOTE };

    const token = creds?.token || (byPassword ? await loginWithPassword(creds, fetchFn) : await loginWithOtp(creds, otp, fetchFn));
    if (!token) throw fail('ההתחברות ליוחננוף לא החזירה token', { code: 'login_shape' });
    let email = null;
    try {
      const d = await gql('{ customer { email } }', undefined, base.branchId, fetchFn, 'customer', { token });
      email = d.customer?.email || null;
    } catch (e) {
      if (e.code === 'blocked') throw e;
      throw fail('ההתחברות ליוחננוף לא נקלטה: ' + e.message, { code: 'login_shape', cause: e });
    }
    return { ...base, guest: false, token, userId: email, note: '' };
  },

  // Guest: a fresh anonymous cart. Account: the account's cart, emptied first.
  // Then every line is added, the pick-up method set so the site prices the
  // fee, and the cart read back (the add answer's totals lag behind).
  async setCart(session, lines, { fetchFn } = {}) {
    const store = session?.branchId || DEFAULT_STORE;
    const s = { ...session, branchId: store };
    const notes = [];
    if (s.token) {
      const current = await readCart(s, fetchFn);
      if (!current?.id) throw fail('האתר לא החזיר את עגלת החשבון');
      s.cartId = current.id;
      for (const it of current.items || []) {
        try {
          await gql('mutation ($id: String!, $uid: ID!) { removeItemFromCart(input: {cart_id: $id, cart_item_uid: $uid}) { cart { id } } }',
            { id: s.cartId, uid: it.uid }, store, fetchFn, 'remove line', { token: s.token });
        } catch (e) { notes.push(`הסרת ${it.product?.name || it.uid} מהעגלה הקודמת נכשלה`); }
      }
    } else {
      const created = await gql('mutation { createEmptyCart }', undefined, store, fetchFn, 'create cart');
      s.cartId = created.createEmptyCart;
      if (!s.cartId) throw fail('האתר לא פתח עגלת אורח');
    }

    const cartItems = lines.map(l => ({ sku: String(l.productId), quantity: Number(l.qty) || 1 }));
    const added = await gql(`mutation ($cartId: String!, $items: [CartItemInput!]!) {
      addProductsToCart(cartId: $cartId, cartItems: $items) { cart { id } user_errors { code message } } }`,
      { cartId: s.cartId, items: cartItems }, store, fetchFn, 'add to cart', { token: s.token, tolerate: true });
    const errors = added.addProductsToCart?.user_errors || [];

    // The pick-up method makes the site price the fee for this branch; a
    // refusal (e.g. every line failed) is not fatal.
    let feeNote = '';
    try {
      await gql(`mutation ($id: String!) { setShippingMethodsOnCart(input: {cart_id: $id, shipping_methods: [{carrier_code: "instore", method_code: "pickup"}]}) { cart { id } } }`,
        { id: s.cartId }, store, fetchFn, 'set pickup', { token: s.token });
    } catch (e) { if (e.code === 'blocked') throw e; feeNote = 'דמי האיסוף לא נקבעו על ידי האתר'; }

    const cart = await readCart(s, fetchFn);
    const out = (cart?.items || []).map(i => ({
      productId: String(i.product?.sku ?? ''), name: String(i.product?.name || '').trim(),
      qty: Number(i.quantity) || 0, unitPrice: money(i.prices?.price?.value), lineTotal: money(i.prices?.row_total?.value),
      inStock: i.product?.stock_status !== 'OUT_OF_STOCK', note: '',
    }));
    for (const l of lines) {
      if (out.some(o => o.productId === String(l.productId))) continue;
      const err = errors.find(e => String(e.message || '').includes(String(l.productId)));
      out.push({ productId: String(l.productId), name: l.name || '', qty: Number(l.qty) || 1, unitPrice: null, lineTotal: null, inStock: false,
                 note: err ? (err.code === 'INSUFFICIENT_STOCK' || err.code === 'NOT_SALABLE' || /stock|quantity/i.test(err.message) ? 'לא במלאי' : 'המוצר לא נמצא') : 'לא נכנס לעגלה' });
    }
    const subtotal = money(cart?.prices?.subtotal_including_tax?.value);
    const selected = (cart?.shipping_addresses || []).map(a => a?.selected_shipping_method).find(m => m?.amount);
    const threshold = money(cart?.pickup_price_free_threshold);
    const fee = selected ? money(selected.amount.value)
      : (subtotal != null && cart?.pickup_price != null ? (threshold != null && subtotal >= threshold ? 0 : money(cart.pickup_price)) : null);
    const discount = money((cart?.prices?.discounts || []).reduce((sum, d) => sum + (Number(d?.amount?.value) || 0), 0)) || null;
    return {
      cartId: String(s.cartId), cartUrl: CART_URL,
      subtotal, deliveryFee: fee, discount, total: selected ? money(cart?.prices?.grand_total?.value) : null,
      minOrder: money(cart?.minimum_order_amount), lines: out,
      note: [...notes, feeNote].filter(Boolean).join(' · '),
      raw: { guest: !s.token, store, errors: errors.map(e => e.code), pickupPrice: cart?.pickup_price ?? null, freeFrom: cart?.pickup_price_free_threshold ?? null },
    };
  },
};
