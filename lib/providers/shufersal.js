// Shufersal — https://www.shufersal.co.il/online
//
// SAP Hybris storefront. The catalog is public JSON; the cart is the
// storefront's own (cookie session + CSRF token, HTML fragments back), and it
// works both for a guest and for an account, so the provider builds a real
// cart either way: as a guest it is an anonymous cart priced for the default
// delivery area, with an account it is the household's own cart.
//
// Verified with curl, 2026-09-26, no session needed:
//   GET https://www.shufersal.co.il/online/he/search/results?q=…&limit=N   (Accept: application/json)
//       → {results:[{code:"P_42411", name, price:{value}, sellingMethod:{code:BY_UNIT|BY_PACKAGE|BY_WEIGHT},
//          stock:{stockLevelStatus:{code:"inStock"}}, secondLevelCategory, unitDescription,
//          pricePerUnit:{value}, unitForComparison, weightIncrement (grams), sku, ean, brandName,
//          cartStatus:{inCart, qty, cartEntryNumber}}], pagination:{totalNumberOfResults}}
//       q may be words ("חלב 3%"), a sku ("42411") or a barcode (one hit).
//   For BY_WEIGHT products price.value is the price per kg; weightIncrement (500 g) is the step.
//
// Cart, verified with curl on an anonymous session, 2026-09-26 (the storefront's
// own calls, main.js `miglog.cart`):
//   GET  /online/he/login → cookies (JSESSIONID, XSRF-TOKEN…) + <meta name="_csrf" content=TOKEN>
//   Every POST carries the token: JSON bodies as a `CSRFToken` header, form bodies as a
//   `CSRFToken` field; without it Hybris answers 405 (that was the "no anonymous cart" of v1).
//   POST /online/he/cart/add   JSON {productCodePost, productCode, sellingMethod, qty, frontQuantity,
//        comment:"", affiliateCode:""}   → 200, an HTML fragment of the cart panel. BY_WEIGHT qty is kg
//        (0.5 → "0.50 ק"ג", line 4.45 ₪ at 8.9/kg); a failed add shows
//        <span class="messageBasket">הוספת הפריט נכשלה</span> and no entry for the product.
//   POST /online/he/cart/update?entryNumber=N&qty=Q&sellingMethod=X   form quantity=Q (qty 0 removes)
//   POST /online/he/cart/remove   form, empty → empties the cart
//   GET  /online/he/cart/load     → the same fragment
//   The fragment holds <article class="miglog-prod" data-product-code data-entry-number data-entry-qty>,
//   <p class="miglog-prod-totalPrize">14.70…</p> per line, #cartTotalItems, and a Dynamic Yield blob
//   `var dySyncCart = {…"value":"18.15","cart":[{"quantity":2,"productId":"P_42411","itemPrice":14.7},
//   {"quantity":500,"productId":"P_22","itemPrice":4.45}]}` (weight quantities in GRAMS, itemPrice =
//   the line total). `.miglog-cart-summary-totalprice` (54.05) is the total "כולל דמי משלוח ושרות":
//   total − lines = the delivery fee (35.9). The cart page is /online/he/cart/cartsummary.
//
// Sign-in, read from the login page and probed once with bogus credentials
// (→ 302 to /online/he/login/?error=true); not yet exercised with a real account:
//   POST /online/he/j_spring_security_check   form j_username (email), j_password, remember-me=True,
//        fail_url=/login/?error=true, CSRFToken   → 302 (to the site on success, to …?error=true on failure).
//   A signed-in session gets 200 on GET /online/he/my-account (anonymous: 302 to the login page).
//   The session may get a new JSESSIONID and CSRF token on login, so both are re-read afterwards.
//   Delivery slots and their fees: GET /online/he/timeSlot/preselection/getHomeDeliverySlots?amount=1.0
//   (→ {} without an address on the session) — the household picks the slot on the site.

import { jsonFetch, money, ProviderError, USER_AGENT, isBlockedPage } from './http.js';

const ID = 'shufersal';
const SITE = 'https://www.shufersal.co.il';
const BASE = `${SITE}/online/he`;
const SEARCH = `${BASE}/search/results`;
const CART_URL = `${BASE}/cart/cartsummary`;

export const GUEST_NOTE = 'עגלת אורח (בלי התחברות): המחירים ודמי המשלוח מהאתר לאזור ברירת המחדל, אבל כדי להזמין צריך להתחבר באתר ולהוסיף את המוצרים';

const fail = (message, extra) => new ProviderError(ID, message, extra);
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

export function mapProduct(r) {
  const sell = r.sellingMethod?.code || 'BY_UNIT';
  const weighed = sell === 'BY_WEIGHT';
  const stepKg = Number(r.weightIncrement) > 0 ? Number(r.weightIncrement) / 1000 : 0.5;
  return {
    productId: String(r.code),
    name: clean(r.name),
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

const decodeEntities = s => String(s || '').replace(/&#0*39;|&#x27;/g, "'").replace(/&quot;|&#0*34;/g, '"').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ');

// The cart panel fragment → what it says. Lines come from the Dynamic Yield
// blob (every line, with its total), quantities from the entry markup (kg for
// weight products; the blob has grams), the total from the summary.
export function parseCartFragment(html) {
  const h = String(html || '');
  const entries = new Map();
  const re = /<article[^>]*class="[^"]*\bmiglog-prod\b[^"]*"[^>]*>/g;
  let m;
  while ((m = re.exec(h))) {
    const tag = m[0];
    const attr = n => { const a = tag.match(new RegExp(`${n}="([^"]*)"`)); return a ? a[1] : null; };
    const code = attr('data-product-code');
    if (!code || entries.has(code)) continue;
    const after = h.slice(m.index, m.index + 12000);
    const totalM = after.match(/miglog-prod-totalPrize[^>]*>\s*([\d.,]+)/);
    const nameM = after.match(/miglog-prod-name[\s\S]{0,1500}?data-product-code="[^"]*">([^<]*)</);
    entries.set(code, {
      entryNumber: attr('data-entry-number') != null ? Number(attr('data-entry-number')) : null,
      qty: attr('data-entry-qty') != null ? Number(attr('data-entry-qty')) : null,
      lineTotal: totalM ? money(totalM[1]) : null,
      name: nameM ? clean(decodeEntities(nameM[1])) : '',
      byWeight: /miglog-sellingmethod-by_weight/.test(tag),
    });
  }
  let blob = null;
  const dy = h.match(/var dySyncCart\s*=\s*(\{[\s\S]*?\});/);
  if (dy) { try { blob = JSON.parse(dy[1]); } catch { blob = null; } }
  for (const l of blob?.properties?.cart || []) {
    const code = String(l.productId || '');
    if (!code) continue;
    const e = entries.get(code) || { entryNumber: null, qty: null, lineTotal: null, name: '', byWeight: false };
    if (e.lineTotal == null) e.lineTotal = money(l.itemPrice);
    if (e.qty == null) e.qty = e.byWeight ? Number(l.quantity) / 1000 : Number(l.quantity);
    entries.set(code, e);
  }
  const totalItems = Number((h.match(/id="cartTotalItems"[^>]*>\s*(\d+)/) || [])[1]);
  const total = money((h.match(/miglog-cart-summary-totalprice[^>]*>\s*([\d.,]+)/) || [])[1]);
  const linesTotal = money(blob?.properties?.value);
  const error = clean(decodeEntities((h.match(/<span[^>]*class="messageBasket"[^>]*>([^<]*)</) || [])[1] || ''));
  return { entries, totalItems: Number.isFinite(totalItems) ? totalItems : null, total, linesTotal, error };
}

// A cookie-jar session on the storefront, with the CSRF token every POST needs.
async function openSession(fetchFn = fetch) {
  const jar = new Map();
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const take = res => {
    for (const c of (res.headers?.getSetCookie?.() || [])) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
  };
  const s = {
    csrf: '',
    async request(path, { method = 'GET', json, form, headers = {}, redirect = 'manual', label = path } = {}) {
      const res = await fetchFn(`${BASE}${path}`, {
        method, redirect,
        headers: {
          'user-agent': USER_AGENT, accept: 'text/html, application/json, */*', cookie: cookieHeader(),
          ...(json !== undefined ? { 'content-type': 'application/json', CSRFToken: s.csrf } : {}),
          ...(form !== undefined ? { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' } : {}),
          ...headers,
        },
        body: json !== undefined ? JSON.stringify(json) : form !== undefined ? new URLSearchParams({ ...form, CSRFToken: s.csrf }).toString() : undefined,
      });
      take(res);
      const text = await res.text();
      if (isBlockedPage(res.status, text)) {
        const b = new Error(`shufersal ${label}: האתר חוסם גישה משרתים — אפשר להריץ את הספק הזה ממחשב ביתי (PROVIDER_SHUFERSAL_RUNNER=external)`);
        b.code = 'blocked'; b.status = res.status; throw b;
      }
      const meta = text.match(/name="_csrf"\s+content="([^"]+)"/);
      if (meta) s.csrf = meta[1];
      return { status: res.status, text, location: res.headers?.get?.('location') || '' };
    },
    cookies: () => Object.fromEntries(jar),
    restore(cookies, csrf) { for (const [k, v] of Object.entries(cookies || {})) jar.set(k, v); if (csrf) s.csrf = csrf; return s; },
  };
  const page = await s.request('/login', { redirect: 'follow', label: 'login page' });
  if (page.status >= 400) throw fail(`דף הכניסה של שופרסל ענה HTTP ${page.status}`, { status: page.status });
  if (!s.csrf) throw fail('דף הכניסה של שופרסל לא הכיל CSRF token', { code: 'login_shape' });
  return s;
}

const sessionOf = (session, fetchFn) => openSession(fetchFn).then(s => s.restore(session?.cookies, session?.csrf));

export default {
  id: ID,
  name: 'שופרסל',
  site: SITE,
  guest: true,
  cartUrl: () => CART_URL,

  // The browser runner (lib/ordering/browser.js): the storefront's session is its
  // cookies, which the page sends by itself; /my-account ends on the login
  // page unless signed in.
  browser: {
    home: `${BASE}/`,
    async session({ fetchFn, delivery }) {
      const res = await fetchFn(`${BASE}/my-account`, { redirect: 'follow' });
      if (res.status !== 200 || /\/login/.test(res.url || '')) return null;
      return { branchId: delivery?.branchId || 'online', branchName: delivery?.branchName || 'שופרסל אונליין', userId: null,
               guest: false, token: 'cookie', cookies: {}, csrf: '', note: '' };
    },
  },

  async resolveDelivery(address) {
    return { branchId: 'online', branchName: 'שופרסל אונליין', areaId: null, deliveryFee: null, minOrder: null,
             note: address ? '' : 'לא הוגדרה כתובת משלוח' };
  },

  async search(q, { limit = 20, fetchFn } = {}) {
    return search(q, Math.min(50, limit), fetchFn);
  },

  // Opens a storefront session; with credentials, signs it in. The session
  // carries its cookies and CSRF token — setCart opens it again from them.
  async login(creds, delivery, { fetchFn } = {}) {
    const s = await openSession(fetchFn);
    const base = { branchId: delivery?.branchId || 'online', branchName: delivery?.branchName || 'שופרסל אונליין', userId: null };
    if (!(creds?.user && creds?.pass)) return { ...base, guest: true, token: null, cookies: s.cookies(), csrf: s.csrf, note: GUEST_NOTE };

    const r = await s.request('/j_spring_security_check', {
      method: 'POST', label: 'login',
      form: { j_username: creds.user, j_password: creds.pass, 'remember-me': 'True', fail_url: '/login/?error=true' },
      headers: { referer: `${BASE}/login` },
    });
    if (/error=true/.test(r.location) || (r.status === 200 && /id="loginForm"/.test(r.text))) {
      throw fail('ההתחברות לשופרסל נדחתה — בדקו מייל וסיסמה', { status: r.status });
    }
    if (r.status >= 400) throw fail(`ההתחברות לשופרסל נכשלה: HTTP ${r.status}`, { status: r.status });
    // Prove it, and pick up the session's fresh CSRF token on the way.
    const me = await s.request('/my-account', { label: 'my account' });
    if (me.status !== 200) throw fail('ההתחברות לשופרסל לא נקלטה — האתר עדיין מבקש להתחבר', { code: 'login_shape', status: me.status });
    return { ...base, guest: false, token: 'cookie', cookies: s.cookies(), csrf: s.csrf, note: '' };
  },

  // Empties the session's cart, adds every line, then loads the cart once
  // more to read what it holds and costs.
  async setCart(session, lines, { fetchFn } = {}) {
    const s = await sessionOf(session, fetchFn);
    const notes = new Map();
    let note = '';
    const cleared = await s.request('/cart/remove', { method: 'POST', form: {}, label: 'empty cart' });
    if (cleared.status >= 400) note = `ניקוי העגלה נכשל (HTTP ${cleared.status})`;

    for (const l of lines) {
      const qty = Number(l.qty) || 1;
      const sellingMethod = l.soldBy === 'weight' ? 'BY_WEIGHT' : (l.meta?.sellingMethod === 'BY_PACKAGE' ? 'BY_PACKAGE' : 'BY_UNIT');
      const r = await s.request('/cart/add', {
        method: 'POST', label: 'add to cart',
        json: { productCodePost: String(l.productId), productCode: String(l.productId), sellingMethod, qty, frontQuantity: qty, comment: '', affiliateCode: '' },
      });
      if (r.status >= 400) { notes.set(String(l.productId), `HTTP ${r.status}`); continue; }
      const parsed = parseCartFragment(r.text);
      if (!parsed.entries.has(String(l.productId))) notes.set(String(l.productId), parsed.error || 'לא נכנס לעגלה');
    }
    // The final state comes from a fresh load: an add that failed answers a
    // fragment with its error, not necessarily the whole cart.
    const cart = parseCartFragment((await s.request('/cart/load', { label: 'load cart' })).text);

    const out = lines.map(l => {
      const pid = String(l.productId);
      const e = cart.entries.get(pid);
      const qty = e?.qty ?? (Number(l.qty) || 1);
      if (!e) return { productId: pid, name: l.name || '', qty, unitPrice: null, lineTotal: null, inStock: false, note: notes.get(pid) || 'לא נכנס לעגלה' };
      const lineTotal = e.lineTotal;
      const unitPrice = lineTotal != null && qty > 0 ? Math.round(lineTotal / qty * 100) / 100 : null;
      return { productId: pid, name: e.name || l.name || '', qty, unitPrice, lineTotal, inStock: true, note: '' };
    });
    const subtotal = cart.linesTotal ?? money(out.reduce((sum, o) => sum + (o.lineTotal || 0), 0));
    const fee = cart.total != null && subtotal != null && cart.total - subtotal > 0.005 ? money(cart.total - subtotal) : null;
    return {
      cartId: null, cartUrl: CART_URL, subtotal, deliveryFee: fee, discount: null, total: cart.total, minOrder: null,
      lines: out, note: [note, fee != null ? 'דמי המשלוח חושבו מההפרש בין הסכום לתשלום לסכום המוצרים' : ''].filter(Boolean).join(' · '),
      raw: { guest: session?.guest !== false, totalItems: cart.totalItems, total: cart.total, linesTotal: cart.linesTotal },
    };
  },
};
