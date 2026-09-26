// Rami Levy — https://www.rami-levy.co.il
//
// Guest mode prices a REAL cart: the public catalog for search, the public
// address lookup + delivery-slot call for the store and the delivery fee, and
// the cart endpoint, which prices any list anonymously, delivery line
// included. The household then rebuilds it on the site by hand.
//
// Account mode fills the household's own cart, which needs the account's
// `EcomToken`. The site's sign-in is: email → code by SMS → token. It also
// demands a reCAPTCHA token on that call (verified: without one the site
// answers 422 "אנא וודא שאתה לא רובוט"), which the app never fakes. So:
//   - PROVIDER_RAMILEVY_USER (the account's email) + the SMS relay (lib/ordering/otp.js,
//     HOUSEHOLD_PHONE is the number the code goes to) runs the real
//     flow; if the site insists on the captcha, the run says so and prices the
//     list as a guest instead.
//   - PROVIDER_RAMILEVY_TOKEN: an EcomToken copied from the household's own
//     browser session (DevTools → any www-api request → request header
//     EcomToken) skips the sign-in; its lifetime is unknown, an expired one
//     is reported and the run falls back to guest pricing too.
//
// Verified with curl, 2026-09-26, no session needed:
//   POST https://www.rami-levy.co.il/api/catalog {q, store, aggs:1}
//        → {q, total, data:[{id, name, barcode, price:{price}, department:{name}, group:{name},
//           prop:{by_kilo, by_kilo_content, sw_shakil, unit}, available_in:[storeIds], unit}]}
//        q may be several words ("חלב 3%") or a barcode (exactly one hit).
//   GET  https://www.rami-levy.co.il/api/stores → {stores:{data:[{name, city, street, internet_store_id, delivery}]}}
//   GET  https://www.rami-levy.co.il/api/address-autocomplete/city?q=…    → {data:[{city_name, city_id}]}
//   GET  …/address-autocomplete/street?q=…&city_id=…                        → {data:[{street_id, street_name}]}
//   POST https://www-api.rami-levy.co.il/api/v2/site/supply/get-supply-date
//        {only_area_availability:false, city_id, street_id, street_name, home_num, entrance:null,
//         is_save_request:false, user_id:null, name:null, email:null, city, street, street_number, showStreet:0}
//        → {status:200, data:{"YYYY-MM-DD":[{storeId, areaId, stripId, fromHour, toHour, orderUntilHour,
//           active, deliveryCost}]}}   (statusApi 2 = no delivery there, 1 = street needed)
//   POST https://www.rami-levy.co.il/api/v2/cart {store, isClub:0, supplyAt:<ISO>, items:{"<id>":"<qty>"}, meta:null}
//        → {price (lines without delivery), discount, quantity, items:[{id, name, price, quantity,
//           FormatedTotalPrice, is_delivery, …}]}; the line with is_delivery:true is the fee (35.9 at
//        store 331; club price 29.9). The body is the WHOLE cart every time. A by-weight product's
//        quantity is KILOGRAMS (0.5 → 3.45 at 6.9/kg). Works with no token at all; with
//        `EcomToken: <token>` it is the account's cart (read from the bundle).
//   Headers the site sends: Accept, Content-Type, Locale: he. No cookies, no CSRF.
//
// Sign-in, read from the bundle (rl/b5b860c.js) and probed once (→ 422); not yet exercised
// with a real account:
//   POST https://www-api.rami-levy.co.il/api/v2/site/auth/login
//        {username:<email>, password:null, restore_account:false, recaptcha:<token>, phone:null,
//         delivery_method:"sms", id_delivery_times:null}
//        → 200 {otp_required:true, phone_last_digits, …} | {phone_required:true} | status -3 (no such user),
//          3 (rate limited), 4 (email not verified) | 422 {errors:{recaptcha:[…], username:[…]}}
//        then the same body + otp_code:"123456" → {user:{id, token, …}, cart:{items:{id: qty}}, …}
//   DELETE https://www-api.rami-levy.co.il/api/v2/site/cart/delete   (EcomToken) empties the account's cart;
//   not needed since POST /api/v2/cart replaces it whole.
//   The cart page is https://www.rami-levy.co.il/he/basket.
// Both hosts are behind Cloudflare, which may reject Vercel's foreign IPs → PROVIDER_RAMILEVY_RUNNER=external.

import { jsonFetch, money, ProviderError } from './http.js';

const ID = 'ramilevy';
const SITE = 'https://www.rami-levy.co.il';
const API = 'https://www-api.rami-levy.co.il/api/v2/site';
const CATALOG = `${SITE}/api/catalog`;
const STORES = `${SITE}/api/stores`;
const CART = `${SITE}/api/v2/cart`;
const CART_URL = `${SITE}/he/basket`;
const DEFAULT_STORE = 331;

export const GUEST_NOTE = 'עגלת אורח (בלי התחברות): המחירים ודמי המשלוח מהאתר, אבל את העגלה צריך להרכיב באתר אחרי התחברות';
export const CAPTCHA_NOTE = 'רמי לוי דורש reCAPTCHA בהתחברות, שאי אפשר למלא משרת — אפשר להעתיק EcomToken מהדפדפן ל-PROVIDER_RAMILEVY_TOKEN';

const fail = (message, extra) => new ProviderError(ID, message, extra);
const norm = s => String(s || '').replace(/[\s\-–]+/g, ' ').trim();
const HEADERS = { locale: 'he' };
const withToken = token => (token ? { ...HEADERS, ecomtoken: token } : HEADERS);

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

const storeName = async (id, fetchFn) => (await stores({ fetchFn }).catch(() => []))?.find(s => s.id === Number(id))?.name || `סניף ${id}`;

// The delivery slots for the address: the store that serves it, the fee, and
// the first date that can still be ordered. Null when the site has no
// delivery there or the lookup fails.
async function supplyFor(address, fetchFn) {
  const city = (await jsonFetch(`${SITE}/api/address-autocomplete/city`, { query: { q: address.city }, fetchFn, label: 'rami levy city' }))?.data?.[0];
  if (!city?.city_id) return { error: `העיר "${address.city}" לא נמצאה באתר` };
  const street = (await jsonFetch(`${SITE}/api/address-autocomplete/street`, { query: { q: address.street, city_id: city.city_id }, fetchFn, label: 'rami levy street' }).catch(() => null))?.data?.[0] || null;
  const d = await jsonFetch(`${API}/supply/get-supply-date`, {
    method: 'POST', headers: HEADERS, fetchFn, label: 'rami levy supply',
    body: {
      only_area_availability: false, city_id: city.city_id, street_id: street?.street_id ?? null, street_name: street?.street_name || address.street,
      home_num: address.house, entrance: address.entrance || null, is_save_request: false, user_id: null, name: null, email: null,
      city: city.city_name, street: street?.street_name || address.street, street_number: address.house, showStreet: street ? 0 : 1,
    },
  });
  if (d?.statusApi === 2 || d?.data?.statusApi === 2) return { error: 'רמי לוי לא מספק לכתובת הזאת' };
  const days = d?.data && typeof d.data === 'object' && !Array.isArray(d.data) ? d.data : {};
  const slots = Object.entries(days).sort(([a], [b]) => a.localeCompare(b)).flatMap(([date, list]) => (Array.isArray(list) ? list : []).map(s => ({ ...s, date })));
  const slot = slots.find(s => s.active) || slots[0];
  if (!slot) return { error: 'האתר לא החזיר חלונות משלוח לכתובת' };
  return { storeId: Number(slot.storeId) || DEFAULT_STORE, areaId: slot.areaId ?? null, fee: money(slot.deliveryCost), date: slot.date, cityName: city.city_name };
}

export default {
  id: ID,
  name: 'רמי לוי',
  site: SITE,
  guest: true,
  otp: true, otpByEmail: true, // USER = the account's email; the code comes by SMS (PHONE is only sent when the site asks for it)
  handoverToken: true, // or PROVIDER_RAMILEVY_TOKEN, an EcomToken from the browser
  cartUrl: () => CART_URL,

  // The browser runner (lib/ordering/browser.js): the site keeps the signed-in user in
  // localStorage.ramilevy.authuser.user (a guest has user null and a
  // guestToken; seen 2026-09-26); its token is the account's EcomToken.
  browser: {
    home: `${SITE}/he`,
    async session({ storage, fetchFn, delivery }, p) {
      const token = (await storage('ramilevy'))?.authuser?.user?.token;
      return token ? p.login({ token: String(token) }, delivery, { fetchFn }) : null;
    },
  },

  // The store that delivers to the address and its fee, from the site's own
  // slot lookup; a store in the city from the public list as the fallback.
  async resolveDelivery(address, session = null, { fetchFn } = {}) {
    const fallback = { branchId: String(DEFAULT_STORE), branchName: `סניף ${DEFAULT_STORE}`, areaId: null, deliveryFee: null, minOrder: null, supplyDate: null, note: '' };
    if (!address) return { ...fallback, note: 'לא הוגדרה כתובת משלוח' };
    let supplyNote = '';
    try {
      const s = await supplyFor(address, fetchFn);
      if (!s.error) return { ...fallback, branchId: String(s.storeId), branchName: await storeName(s.storeId, fetchFn), areaId: s.areaId, deliveryFee: s.fee, supplyDate: s.date };
      supplyNote = s.error;
    } catch (e) {
      if (e.code === 'blocked') throw e;
      supplyNote = 'בדיקת המשלוח לכתובת נכשלה: ' + e.message.slice(0, 100);
    }
    let list;
    try { list = await stores({ fetchFn }); } catch (e) { return { ...fallback, note: [supplyNote, 'רשימת הסניפים לא נטענה: ' + e.message].filter(Boolean).join(' · ') }; }
    const city = norm(address.city);
    const inCity = list.filter(s => s.id && (s.city === city || s.city.startsWith(city) || city.startsWith(s.city.split(' ')[0]) && s.city.split(' ')[0].length > 2));
    const pick = inCity.find(s => s.delivery) || inCity[0];
    if (!pick) return { ...fallback, note: [supplyNote, `לא נמצא סניף ב"${address.city}" — נעשה שימוש בסניף ברירת המחדל`].filter(Boolean).join(' · ') };
    return { ...fallback, branchId: String(pick.id), branchName: pick.name, note: supplyNote };
  },

  async search(q, { limit = 20, delivery, fetchFn } = {}) {
    const store = delivery?.branchId || DEFAULT_STORE;
    return (await catalog(q, store, fetchFn)).slice(0, limit).map(p => mapProduct(p, store));
  },

  // Token from the browser → the account. Email + SMS relay → the site's own
  // flow (which may stop at its captcha). Neither → a guest.
  async login(creds, delivery, { fetchFn, otp } = {}) {
    const base = { branchId: delivery?.branchId || String(DEFAULT_STORE), branchName: delivery?.branchName || null, supplyDate: delivery?.supplyDate || null,
                   deliveryFee: delivery?.deliveryFee ?? null, userId: null };
    if (creds?.token) return { ...base, guest: false, token: creds.token, note: '' };
    if (!creds?.user) return { ...base, guest: true, token: null, note: GUEST_NOTE };
    if (!otp?.wait) throw fail('ההתחברות לרמי לוי צריכה את ממסר קודי ה-SMS (OTP_SECRET)', { code: 'needs_2fa' });

    const body = { username: creds.user, password: null, restore_account: false, recaptcha: '', phone: creds.phone || null, delivery_method: 'sms', id_delivery_times: null };
    const post = (extra, label) => jsonFetch(`${API}/auth/login`, { method: 'POST', headers: HEADERS, body: { ...body, ...extra }, fetchFn, label: 'rami levy ' + label });
    const since = new Date();
    let first;
    try {
      first = await post({}, 'login');
    } catch (e) {
      if (e.code === 'blocked') throw e;
      const errors = e.data?.errors || {};
      if (errors.recaptcha) throw fail(CAPTCHA_NOTE, { code: 'captcha', status: e.status, cause: e });
      if (errors.username) throw fail('רמי לוי: ' + errors.username.join(' '), { status: e.status, cause: e });
      if (e.status === 429 || e.data?.status === 3) throw fail('רמי לוי: יותר מדי ניסיונות התחברות — לנסות שוב מאוחר יותר', { code: 'needs_2fa', status: e.status });
      throw fail('ההתחברות לרמי לוי נכשלה: ' + e.message, { status: e.status, cause: e });
    }
    if (first?.status === -3) throw fail(`רמי לוי לא מכיר את המשתמש ${creds.user}`);
    if (first?.status === 4) throw fail('רמי לוי: כתובת המייל של החשבון עוד לא אומתה באתר');
    if (first?.phone_required && !creds.phone) throw fail('רמי לוי מבקש גם את מספר הטלפון — הגדירו HOUSEHOLD_PHONE', { code: 'needs_2fa' });
    if (!first?.otp_required && !first?.phone_required && !first?.email_otp_required) {
      throw fail('רמי לוי ענה בצורה לא צפויה על ההתחברות', { code: 'login_shape' });
    }
    if (first?.email_otp_required && !first?.otp_required) throw fail('רמי לוי שלח את הקוד למייל, לא ב-SMS — הממסר לא מגיע לשם', { code: 'needs_2fa' });

    const code = await otp.wait(since);
    if (!code) throw fail('קוד ה-SMS מרמי לוי לא הגיע בזמן', { code: 'needs_2fa' });
    let second;
    try {
      second = await post({ otp_code: code }, 'verify');
    } catch (e) {
      if (e.code === 'blocked') throw e;
      if (e.data?.errors?.recaptcha) throw fail(CAPTCHA_NOTE, { code: 'captcha', status: e.status, cause: e });
      throw fail('רמי לוי לא קיבל את הקוד: ' + (e.data?.message || e.message), { status: e.status, cause: e });
    }
    const token = second?.user?.token;
    if (!token) throw fail('ההתחברות לרמי לוי לא החזירה token' + (second?.message ? ': ' + second.message : ''), { code: 'login_shape' });
    return { ...base, guest: false, token, userId: second.user.id ?? null, note: '' };
  },

  // Replaces the (guest or account) cart with the list and reads the site's
  // prices back; the delivery line becomes the fee.
  async setCart(session, lines, { fetchFn } = {}) {
    const store = Number(session?.branchId) || DEFAULT_STORE;
    const items = {};
    for (const l of lines) items[String(l.productId)] = (Number(l.qty) || 1).toFixed(2);
    const supplyAt = session?.supplyDate ? new Date(`${session.supplyDate}T09:00:00+03:00`).toISOString() : new Date().toISOString();
    let d;
    try {
      d = await jsonFetch(CART, { method: 'POST', headers: withToken(session?.token), body: { store, isClub: 0, supplyAt, items, meta: null }, fetchFn, label: 'rami levy cart' });
    } catch (e) {
      if (session?.token && (e.status === 401 || e.status === 403)) throw fail('ה-EcomToken של רמי לוי לא התקבל — כנראה פג; העתיקו חדש מהדפדפן', { code: 'token_expired', status: e.status, cause: e });
      throw e;
    }
    const all = Array.isArray(d?.items) ? d.items : [];
    const delivery = all.find(i => i.is_delivery);
    const byId = new Map(all.filter(i => !i.is_delivery).map(i => [String(i.id), i]));
    const out = lines.map(l => {
      const pid = String(l.productId);
      const it = byId.get(pid);
      const qty = it ? Number(it.quantity) || 0 : (Number(l.qty) || 1);
      if (!it) return { productId: pid, name: l.name || '', qty, unitPrice: null, lineTotal: null, inStock: false, note: 'לא נכנס לעגלה' };
      return { productId: pid, name: String(it.name || l.name || '').trim(), qty, unitPrice: money(it.price), lineTotal: money(it.FormatedTotalPrice ?? (Number(it.price) * qty)), inStock: true, note: '' };
    });
    const subtotal = money(d?.price) ?? money(out.reduce((s, o) => s + (o.lineTotal || 0), 0));
    const fee = delivery ? money(delivery.FormatedTotalPrice ?? delivery.price) : (session?.deliveryFee ?? null);
    const discount = money(d?.discount) || null;
    return {
      cartId: null, cartUrl: CART_URL, subtotal, deliveryFee: fee, discount, total: null, minOrder: null, lines: out,
      raw: { guest: !session?.token, store, quantity: d?.quantity ?? null, clubDeliveryFee: delivery ? money(delivery.FormatedTotalPriceClub) : null, supplyAt },
    };
  },
};
