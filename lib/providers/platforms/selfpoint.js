// SelfPoint — the white-label grocery platform behind Tiv Taam, Victory,
// Keshet Teamim and many others. One retailer = one config; this file holds
// the code, <chain>.js files hold the configs.
//
// What each call rests on (retailer 1062 = Tiv Taam was the one probed):
//
//   VERIFIED with curl on 2026-09-26, no account needed
//     GET  /v2/retailers/:rid/branches                       → {branches:[{id,name,city,location}]}
//     GET  /v2/retailers/:rid/branches/:bid/products         → {total, products:[…]}
//          ?query=…&from=0&size=N&filters={"must":{"term":{"branch.isActive":true,"branch.isVisible":true}}}
//          product: {id, names:{'1':{short,long}}, branch:{regularPrice,isOutOfStock,isActive,
//                    isVisible,branchProductId}, isWeighable, weight (avg kg per unit), unitResolution}
//          A product priced at one branch can be unpriced at another, so search
//          and cart must both use the branch that serves the address.
//     GET  /v2/addresses/cities?term=…&size=8                → {cities:[{id,name}]}
//     GET  /v2/addresses/streets?term=…&cityId=…&size=16     → {streets:[{id,name}]}
//     GET  /v2/retailers/:rid/branches/:bid/areas?deliveryTypeId=1&deliveryTypeId=5
//          &address={"city","cityId","street","houseNumber",…}&languageId=2
//          → HTTP 303 with the area as JSON: {id, name, branchId, branchName,
//            deliveryAreaPrice, deliveryMinimumCost, deliveryProductId, isBranchOnline}
//     POST /v2/retailers/:rid/branches/:bid/carts  {lines:[…]}   → 201 {cart:{id, totalPrice, lines:[…]}}
//     PATCH …/carts/:id {lines:[…]}                              → 200 the cart (a line with
//          quantity 0 is removed). Both work WITHOUT a session: a guest cart,
//          which is how a chain prices the list when no account is set.
//          line: {retailerProductId, quantity, soldBy:null, type:1, isCase:false}
//          For a weighable product `quantity` is KILOGRAMS (0.4 → 0.4 × price/kg);
//          with soldBy:"Unit" it is units and the site converts by avg weight.
//          Response line: {retailerProductId, quantity, unitPrice, totalPrice, text,
//                          isProductOutOfStock, product:{isWeighable, weight, branch}}.
//          unitPrice null = the branch doesn't sell it.
//     GET  …/carts/:id is not an API route (answers the SPA's HTML); GET …/carts
//          needs a session ("Token not found") and returns the account's open cart.
//     POST …/carts/:id/_delivery-fees answers {} — the fee comes from the area.
//
//   READ FROM THE PLATFORM'S BUNDLE, not yet exercised with an account (confirm with
//   `npm run order -- login <id>`; expect to adjust field names):
//     POST /v2/retailers/:rid/sessions {username,password,recaptchaHash:''}
//          → {token, userId}; later calls send Authorization: Bearer <token>
//     POST /v2/retailers/:rid/users/:uid/set-area {userId, areaId, areaName, branchId, deliveryTypeId:[1,5]}
//
// Some SelfPoint sites (Victory, Keshet Teamim) sit behind a Cloudflare
// challenge that answers every request from a server with a "Just a moment"
// page; lib/providers/http.js reports that as a `blocked` error.

import { jsonFetch, money, ProviderError } from '../http.js';

const DELIVERY = 1, EXPRESS_DELIVERY = 5;   // delivery type ids
const LINE_PRODUCT = 1, LINE_DELIVERY = 2;  // cart line types

export const GUEST_NOTE = 'עגלת אורח (בלי התחברות): המחירים אמיתיים, אבל כדי להזמין צריך להתחבר באתר ולהוסיף את המוצרים לעגלה שלכם';

const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const auth = session => (session?.token ? { authorization: `Bearer ${session.token}` } : {});

// The provider's product → the shape every provider returns.
export function mapProduct(p, branchId) {
  const b = p.branch || {};
  const n = p.names?.['1'] || {};
  const weighable = Boolean(p.isWeighable);
  return {
    productId: String(p.id),
    name: clean(n.long || n.short || p.localName),
    price: money(b.salePrice ?? b.regularPrice),
    inStock: b.isActive !== false && b.isVisible !== false && !b.isOutOfStock,
    soldBy: weighable ? 'weight' : 'unit',
    // The site accepts any kg amount; 100 g is a sensible step for the household.
    weightStepKg: weighable ? 0.1 : null,
    meta: {
      branchId: Number(branchId) || null, branchProductId: b.branchProductId ?? null,
      barcode: p.barcode ?? null, image: p.image?.url ?? null,
      unitWeightKg: weighable && Number(p.weight) > 0 ? Number(p.weight) : null,
      unitResolution: p.unitResolution ?? null,
      family: p.family?.names?.['1']?.name ?? null,
      categories: (p.family?.categoriesPaths?.[0] || []).map(c => c?.names?.['1']).filter(Boolean),
    },
  };
}

// A cart line as the site returns it → our line shape.
export function mapLine(l) {
  const p = l.product || {};
  const price = money(l.unitPrice ?? p.branch?.regularPrice ?? null);
  const qty = Number(l.quantity) || 0;
  const sold = price != null;
  return {
    productId: String(l.retailerProductId ?? p.id ?? ''),
    name: clean(l.text || p.names?.['1']?.long || p.names?.['1']?.short),
    qty, unitPrice: price,
    lineTotal: money(l.totalPrice ?? (sold ? price * qty : null)),
    inStock: sold && !l.isProductOutOfStock && !p.branch?.isOutOfStock,
    soldBy: p.isWeighable ? 'weight' : 'unit',
    note: sold ? '' : 'לא נמכר בסניף שמשרת את הכתובת',
  };
}

// { id, name, site, retailerId, cartPath? } → a provider object.
export function createSelfPointProvider({ id, name, site, retailerId, cartPath = '/cart' }) {
  const API = `${site}/v2/retailers/${retailerId}`;
  const V2 = `${site}/v2`;
  const fail = (message, extra) => new ProviderError(id, message, extra);
  const label = s => `${id} ${s}`;

  let branchList = null;
  async function branches({ fetchFn } = {}) {
    if (!branchList) {
      const d = await jsonFetch(`${API}/branches`, { fetchFn, label: label('branches') });
      branchList = (d?.branches || []).map(b => ({ id: b.id, name: b.name, city: b.city || '', location: b.location || '' }));
    }
    return branchList;
  }

  async function pickCity(city, fetchFn) {
    const d = await jsonFetch(`${V2}/addresses/cities`, { query: { term: city, size: 8 }, fetchFn, label: label('cities') });
    const list = d?.cities || [];
    const norm = s => clean(s).replace(/[\s\-–]+/g, ' ');
    return list.find(c => norm(c.name) === norm(city)) || list.find(c => norm(c.name).startsWith(norm(city))) || list[0] || null;
  }

  async function pickStreet(street, cityId, fetchFn) {
    const d = await jsonFetch(`${V2}/addresses/streets`, { query: { term: street, cityId, size: 16 }, fetchFn, label: label('streets') });
    const list = d?.streets || [];
    return list.find(s => clean(s.name) === clean(street)) || list.find(s => clean(s.name).startsWith(clean(street))) || list[0] || null;
  }

  const provider = {
    id, name, site,
    // Prices the list as a guest when no account is configured.
    guest: true,
    cartUrl: () => `${site}${cartPath}`,
    branches,

    // The browser runner (lib/ordering/browser.js): the signed-in shop sends its
    // session token with its own API calls; a guest sends none (seen
    // 2026-09-26 on tivtaam.co.il).
    browser: {
      home: `${site}/`,
      async session({ sniffed, fetchFn, delivery }) {
        const token = sniffed('authorization', new RegExp(`^${new URL(site).host.replace(/\./g, '\\.')}$`));
        return token ? provider.login({ token }, delivery, { fetchFn }) : null;
      },
    },

    // Which branch serves the address, and what delivery costs there. Cities
    // and streets are public lookups; the area call needs any branch id in its
    // path and answers with the branch that actually serves the address.
    async resolveDelivery(address, session = null, { fetchFn } = {}) {
      const all = await branches({ fetchFn });
      if (!all.length) throw fail(`${name} לא החזיר רשימת סניפים`);
      const fallback = { branchId: String(all[0].id), branchName: all[0].name, areaId: null, areaName: null,
                         deliveryFee: null, minOrder: null, deliveryProductId: null, note: '' };
      if (!address) return { ...fallback, note: 'לא הוגדרה כתובת משלוח — נעשה שימוש בסניף הראשון' };

      const city = await pickCity(address.city, fetchFn);
      if (!city) return { ...fallback, note: `העיר "${address.city}" לא נמצאה באתר` };
      const street = await pickStreet(address.street, city.id, fetchFn).catch(() => null);

      try {
        const d = await jsonFetch(`${API}/branches/${session?.branchId || all[0].id}/areas`, {
          headers: auth(session),
          query: {
            deliveryTypeId: [DELIVERY, EXPRESS_DELIVERY],
            address: {
              city: city.name, cityId: city.id,
              street: street?.name || address.street, streetId: street?.id ?? undefined,
              houseNumber: address.house,
              entrance: address.entrance || undefined, floor: address.floor || undefined,
              apartment: address.apartment || undefined, zipCode: address.zip || undefined,
            },
            languageId: 2,
          },
          fetchFn, label: label('areas'),
        });
        const area = d?.branchId ? d : (Array.isArray(d?.areas) ? d.areas.find(a => a?.branchId) : null);
        if (!area) return { ...fallback, note: 'האתר לא זיהה אזור משלוח לכתובת — נעשה שימוש בסניף הראשון' };
        const branch = all.find(b => String(b.id) === String(area.branchId));
        return {
          branchId: String(area.branchId), branchName: area.branchName || branch?.name || String(area.branchId),
          areaId: area.id ?? null, areaName: area.name || null,
          deliveryFee: money(area.deliveryAreaPrice), minOrder: money(area.deliveryMinimumCost),
          deliveryProductId: area.deliveryProductId ?? null,
          note: area.isBranchOnline === false || area.isBranchDisabled ? 'הסניף שמשרת את הכתובת לא פעיל אונליין כרגע' : '',
        };
      } catch (e) {
        if (e.code === 'blocked') throw e;
        return { ...fallback, note: 'זיהוי אזור המשלוח נכשל (' + (e.status ? 'HTTP ' + e.status : e.message) + ') — נעשה שימוש בסניף הראשון' };
      }
    },

    async search(q, { limit = 20, delivery, fetchFn } = {}) {
      const bid = delivery?.branchId || (await branches({ fetchFn }))[0]?.id;
      const d = await jsonFetch(`${API}/branches/${bid}/products`, {
        query: { query: q, from: 0, size: limit, filters: { must: { term: { 'branch.isActive': true, 'branch.isVisible': true } } } },
        fetchFn, label: label('search'),
      });
      return (d?.products || []).map(p => mapProduct(p, bid));
    },

    // With credentials: a real session, whose open cart setCart() replaces.
    // Without: a guest session — the cart is created anonymously and priced,
    // but it is not the household's cart on the site.
    async login(creds, delivery, { fetchFn } = {}) {
      const base = {
        branchId: delivery?.branchId || (await branches({ fetchFn }))[0]?.id,
        branchName: delivery?.branchName || null, areaId: delivery?.areaId || null, areaName: delivery?.areaName || null,
        deliveryProductId: delivery?.deliveryProductId || null,
        deliveryFee: delivery?.deliveryFee ?? null, minOrder: delivery?.minOrder ?? null,
      };
      // A token the signed-in browser already holds: the site knows the account's area.
      if (creds?.token) return { ...base, guest: false, token: creds.token, userId: null, cartId: null, note: '' };
      if (!creds?.user || !creds?.pass) return { ...base, guest: true, token: null, userId: null, cartId: null, note: GUEST_NOTE };

      let d;
      try {
        d = await jsonFetch(`${API}/sessions`, {
          method: 'POST', body: { username: creds.user, password: creds.pass, recaptchaHash: '' },
          fetchFn, label: label('login'),
        });
      } catch (e) {
        if (e.code === 'blocked') throw e;
        throw fail(e.status === 401 || e.status === 400 ? `ההתחברות ל${name} נדחתה — בדקו שם משתמש וסיסמה` : `ההתחברות ל${name} נכשלה: ` + e.message, { status: e.status, cause: e });
      }
      const token = d?.token || d?.session?.token;
      const userId = d?.userId ?? d?.id ?? d?.session?.userId;
      if (!token || !userId) throw fail(`ההתחברות ל${name} לא החזירה token/userId`, { code: 'login_shape' });
      const session = { ...base, guest: false, token, userId, cartId: d?.cartId || null, note: '' };

      // Tell the account which area/branch the cart is for, when we know it.
      if (session.areaId) {
        try {
          await jsonFetch(`${API}/users/${userId}/set-area`, {
            method: 'POST', headers: auth(session),
            body: { userId, areaId: session.areaId, areaName: session.areaName || '', branchId: Number(session.branchId),
                    deliveryTypeId: [DELIVERY, EXPRESS_DELIVERY], cartId: session.cartId, includeDeliveryFeeInCart: false },
            fetchFn, label: label('set-area'),
          });
        } catch (e) {
          session.note = 'set-area נכשל: ' + e.message;
        }
      }
      return session;
    },

    // Replaces the cart with `lines` and returns it priced. Weight lines arrive
    // in kg, which is exactly what the site takes for weighable products.
    async setCart(session, lines, { fetchFn } = {}) {
      const base = `${API}/branches/${session.branchId}/carts`;
      const headers = auth(session);
      const toLine = (productId, quantity) => ({ retailerProductId: Number(productId), quantity, soldBy: null, type: LINE_PRODUCT, isCase: false });
      const wanted = new Map(lines.map(l => [String(l.productId), Number(l.qty) || 1]));
      const payload = [...wanted].map(([pid, q]) => toLine(pid, q));
      let cartId = session.cartId || null;

      if (session.token) {
        // The account's open cart: keep its id, zero every line we don't want.
        const current = await jsonFetch(base, { headers, fetchFn, label: label('get cart') }).catch(e => { if (e.status === 404) return null; throw e; });
        const cart = current?.cart || current || {};
        cartId = cart.id || cartId;
        for (const l of cart.lines || []) {
          const pid = String(l.retailerProductId ?? '');
          if (pid && (l.type == null || l.type === LINE_PRODUCT) && !wanted.has(pid)) payload.push(toLine(pid, 0));
        }
      }
      const extra = session.deliveryProductId ? { deliveryProduct_Id: session.deliveryProductId, deliveryType: DELIVERY } : {};
      const saved = await jsonFetch(cartId ? `${base}/${cartId}` : base, {
        method: cartId ? 'PATCH' : 'POST', headers, body: { lines: payload, ...extra }, fetchFn, label: label('save cart'),
      });
      const c = saved?.cart || saved || {};
      const all = c.lines || [];
      const outLines = all.filter(l => (l.type == null || l.type === LINE_PRODUCT) && Number(l.quantity) > 0).map(mapLine);
      const deliveryLine = all.find(l => l.type === LINE_DELIVERY);
      const sum = outLines.reduce((s, l) => s + (l.lineTotal || 0), 0);

      return {
        cartId: String(c.id || cartId || ''), cartUrl: `${site}${cartPath}`,
        subtotal: money(c.totalPrice ?? sum),
        deliveryFee: deliveryLine ? money(deliveryLine.totalPrice) : (session.deliveryFee ?? null),
        discount: money(c.totalPotentialGiftsClubDiscount) || null,
        total: null, minOrder: session.minOrder ?? null,
        lines: outLines,
        raw: { id: c.id ?? null, guest: !session.token, lineCount: all.length, totalPrice: c.totalPrice ?? null, deliveryCostWithoutTax: c.deliveryCostWithoutTax ?? null },
      };
    },
  };
  return provider;
}
