// Tiv Taam — https://www.tivtaam.co.il
//
// The site is a SelfPoint white-label shop (retailer 1062, AngularJS front
// end) talking to a same-origin JSON API under /v2. What each call below rests
// on, and how sure it is:
//
//   VERIFIED (curl, 2026-09-26, no session needed)
//     GET  /v2/retailers/1062/branches                       → {branches:[{id,name,city,location}]}
//     GET  /v2/retailers/1062/branches/:bid/products         → {total, products:[…]}
//          ?query=…&from=0&size=N&filters={"must":{"term":{"branch.isActive":true,"branch.isVisible":true}}}
//          product: {id, names:{'1':{short,long}}, branch:{regularPrice,isOutOfStock,isActive,
//                    isVisible,branchProductId}, isWeighable, weight (avg kg per unit), unitResolution}
//     GET  /v2/addresses/cities?term=…&size=8                → {cities:[{id,name}]}
//     GET  /v2/addresses/streets?term=…&cityId=…&size=16     → {streets:[{id,name}]}
//
//   READ FROM THE SITE'S OWN BUNDLE (public-cdn-prd.self-point.com), not yet
//   exercised with an account — the CLI (`npm run order -- login tivtaam`,
//   `… cart tivtaam`) is how to confirm each one:
//     POST /v2/retailers/1062/sessions {username,password,recaptchaHash}
//          → session {token, userId, …}; later calls send Authorization: Bearer <token>
//     GET  /v2/retailers/1062/branches/:bid/areas?deliveryTypeId=[1,5]&address={…}&languageId=2
//          → the delivery area serving an address (branch, fee)
//     POST /v2/retailers/1062/users/:uid/set-area {userId, areaId, areaName, branchId, deliveryTypeId:[…]}
//     GET  /v2/retailers/1062/branches/:bid/carts             → the user's open cart
//     POST /v2/retailers/1062/branches/:bid/carts             → create;  PATCH …/carts/:id → update
//          {lines:[{retailerProductId, quantity, soldBy:null, type:1, isCase:false}]}
//          Weighable products are ordered in UNITS; the site prices a line as
//          regularPrice × product.weight (avg kg) × quantity. So a weight line we
//          are asked to add (qty in kg) becomes ceil(kg / weight) units.
//     POST /v2/retailers/1062/branches/:bid/carts/:id/_delivery-fees {deliveryProductIds, lines, timeTravels}
//
// No captcha keys appear in the retailer's public config, so recaptchaHash
// is sent empty.

import { jsonFetch, money, ProviderError } from './http.js';

const ID = 'tivtaam';
const SITE = 'https://www.tivtaam.co.il';
const RID = 1062;
const API = `${SITE}/v2/retailers/${RID}`;
const V2 = `${SITE}/v2`;

const DELIVERY = 1, EXPRESS_DELIVERY = 5;   // SP_SERVICES delivery type ids
const LINE_PRODUCT = 1;                      // CART_LINE_TYPES.PRODUCT
const IN_STOCK = { must: { term: { 'branch.isActive': true, 'branch.isVisible': true } } };

const fail = (message, extra) => new ProviderError(ID, message, extra);
const auth = session => ({ authorization: `Bearer ${session.token}` });
const fill = (path, session) => path.replace(':uid', String(session.userId)).replace(':bid', String(session.branchId));

let branchList = null;
export async function branches({ fetchFn } = {}) {
  if (!branchList) {
    const d = await jsonFetch(`${API}/branches`, { fetchFn, label: 'tivtaam branches' });
    branchList = (d?.branches || []).map(b => ({ id: b.id, name: b.name, city: b.city || '', location: b.location || '' }));
  }
  return branchList;
}

// The provider's product → the shape every provider returns.
export function mapProduct(p, branchId) {
  const b = p.branch || {};
  const n = p.names?.['1'] || {};
  const name = String(n.long || n.short || p.localName || '').replace(/\s+/g, ' ').trim();
  const weighable = Boolean(p.isWeighable);
  const unitWeightKg = weighable && Number(p.weight) > 0 ? Number(p.weight) : null;
  return {
    productId: String(p.id),
    name,
    price: money(b.salePrice ?? b.regularPrice),
    inStock: b.isActive !== false && b.isVisible !== false && !b.isOutOfStock,
    soldBy: weighable ? 'weight' : 'unit',
    weightStepKg: weighable ? 0.1 : null,
    meta: {
      branchId: Number(branchId) || null, branchProductId: b.branchProductId ?? null,
      barcode: p.barcode ?? null, image: p.image?.url ?? null,
      unitWeightKg, unitResolution: p.unitResolution ?? null,
      family: p.family?.names?.['1']?.name ?? null,
    },
  };
}

// A cart line as the site returns it → our line shape.
function mapLine(l) {
  const p = l.product || {};
  const b = p.branch || {};
  const weighable = Boolean(p.isWeighable) && Number(p.weight) > 0;
  const price = money(b.salePrice ?? b.regularPrice ?? l.price);
  const units = Number(l.quantity) || 0;
  const qty = weighable ? Math.round(units * Number(p.weight) * 1000) / 1000 : units;
  const lineTotal = money(l.totalPrice ?? l.finalPrice ?? (price != null ? price * (weighable ? Number(p.weight) : 1) * units : null));
  return {
    productId: String(l.retailerProductId ?? p.id ?? ''),
    name: String(p.names?.['1']?.long || p.names?.['1']?.short || l.name || '').trim(),
    qty, unitPrice: price, lineTotal,
    inStock: !(b.isOutOfStock || l.isProductOutOfStock),
    note: weighable ? `${units} יח׳ באתר (≈${Number(p.weight)} ק"ג ליח׳)` : '',
  };
}

async function pickCity(city, fetchFn) {
  const d = await jsonFetch(`${V2}/addresses/cities`, { query: { term: city, size: 8 }, fetchFn, label: 'tivtaam cities' });
  const list = d?.cities || [];
  const norm = s => String(s || '').replace(/[\s\-–]+/g, ' ').trim();
  return list.find(c => norm(c.name) === norm(city)) || list.find(c => norm(c.name).startsWith(norm(city))) || list[0] || null;
}

async function pickStreet(street, cityId, fetchFn) {
  const d = await jsonFetch(`${V2}/addresses/streets`, { query: { term: street, cityId, size: 16 }, fetchFn, label: 'tivtaam streets' });
  const list = d?.streets || [];
  const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
  return list.find(s => norm(s.name) === norm(street)) || list.find(s => norm(s.name).startsWith(norm(street))) || list[0] || null;
}

export default {
  id: ID,
  name: 'טיב טעם',
  site: SITE,
  cartUrl: () => `${SITE}/cart`,

  // Which branch/area serves the address. Cities and streets are public
  // lookups; the area itself needs the branch-scoped call, tried with the
  // first branch and falling back to "branch unknown, first branch" so the
  // catalog is still searchable for the pin screen.
  async resolveDelivery(address, session = null, { fetchFn } = {}) {
    const all = await branches({ fetchFn });
    if (!all.length) throw fail('טיב טעם לא החזיר רשימת סניפים');
    const fallback = { branchId: String(all[0].id), branchName: all[0].name, areaId: null, deliveryFee: null, minOrder: null, note: '' };
    if (!address) return { ...fallback, note: 'לא הוגדרה כתובת משלוח' };

    const city = await pickCity(address.city, fetchFn);
    if (!city) return { ...fallback, note: `העיר "${address.city}" לא נמצאה` };
    const street = await pickStreet(address.street, city.id, fetchFn);

    try {
      const bid = session?.branchId || all[0].id;
      const d = await jsonFetch(`${API}/branches/${bid}/areas`, {
        headers: session ? auth(session) : {},
        query: {
          deliveryTypeId: [DELIVERY, EXPRESS_DELIVERY],
          address: {
            city: city.name, cityId: city.id, street: street?.name || address.street, streetId: street?.id ?? null,
            houseNumber: address.house, entrance: address.entrance || null, floor: address.floor || null,
            apartment: address.apartment || null, zipCode: address.zip || null,
          },
          languageId: 2,
        },
        fetchFn, label: 'tivtaam areas',
      });
      const area = Array.isArray(d?.areas) ? d.areas[0] : (d?.area || d);
      const branchId = area?.branchId ?? area?.branch?.id;
      if (!area?.id || !branchId) return { ...fallback, note: 'האזור לא זוהה — נעשה שימוש בסניף הראשון' };
      const branch = all.find(b => String(b.id) === String(branchId));
      return {
        branchId: String(branchId), branchName: branch?.name || area.name || String(branchId), areaId: area.id,
        areaName: area.name || null,
        deliveryFee: money(area.deliveryFee ?? area.deliveryProduct?.branch?.regularPrice ?? null),
        minOrder: money(area.minimumOrderPrice ?? area.minOrder ?? null),
        deliveryProductId: area.deliveryProduct_Id ?? area.deliveryProductId ?? null, note: '',
      };
    } catch (e) {
      return { ...fallback, note: 'האזור לא זוהה (' + (e.status ? 'HTTP ' + e.status : e.message) + ') — נעשה שימוש בסניף הראשון' };
    }
  },

  async search(q, { limit = 20, delivery, fetchFn } = {}) {
    const bid = delivery?.branchId || (await branches({ fetchFn }))[0]?.id;
    const d = await jsonFetch(`${API}/branches/${bid}/products`, {
      query: { query: q, from: 0, size: limit, filters: IN_STOCK }, fetchFn, label: 'tivtaam search',
    });
    return (d?.products || []).map(p => mapProduct(p, bid));
  },

  async login(creds, delivery, { fetchFn } = {}) {
    if (!creds?.user || !creds?.pass) throw fail('חסרים פרטי התחברות (PROVIDER_TIVTAAM_USER / _PASS)', { code: 'no_creds' });
    let d;
    try {
      d = await jsonFetch(`${API}/sessions`, {
        method: 'POST', body: { username: creds.user, password: creds.pass, recaptchaHash: '' },
        fetchFn, label: 'tivtaam login',
      });
    } catch (e) {
      throw fail(e.status === 401 || e.status === 400 ? 'ההתחברות לטיב טעם נדחתה — בדקו שם משתמש וסיסמה' : 'ההתחברות לטיב טעם נכשלה: ' + e.message, { status: e.status, cause: e });
    }
    const token = d?.token || d?.session?.token;
    const userId = d?.userId ?? d?.id ?? d?.session?.userId;
    if (!token || !userId) throw fail('ההתחברות לטיב טעם לא החזירה token/userId', { code: 'login_shape' });

    const session = { token, userId, branchId: delivery?.branchId || d?.branchId || null, areaId: delivery?.areaId || null, cartId: d?.cartId || null };
    if (!session.branchId) session.branchId = (await branches({ fetchFn }))[0]?.id;

    // Tell the account which area/branch the cart is for, when we know it.
    if (delivery?.areaId) {
      try {
        await jsonFetch(fill(`${API}/users/:uid/set-area`, session), {
          method: 'POST', headers: auth(session),
          body: { userId, areaId: delivery.areaId, areaName: delivery.areaName || '', branchId: Number(delivery.branchId), deliveryTypeId: [DELIVERY, EXPRESS_DELIVERY], cartId: session.cartId, includeDeliveryFeeInCart: false },
          fetchFn, label: 'tivtaam set-area',
        });
      } catch (e) {
        session.note = 'set-area נכשל: ' + e.message;
      }
    }
    return session;
  },

  // Replaces the account's open cart with `lines` and reads it back priced.
  async setCart(session, lines, { fetchFn } = {}) {
    const cartsUrl = fill(`${API}/branches/:bid/carts`, session);
    const current = await jsonFetch(cartsUrl, { headers: auth(session), fetchFn, label: 'tivtaam get cart' }).catch(e => { if (e.status === 404) return null; throw e; });
    const cart = current?.cart || current || {};
    const cartId = cart.id || session.cartId || null;
    const existing = (cart.lines || []).filter(l => l.type == null || l.type === LINE_PRODUCT);

    const wanted = new Map();
    for (const l of lines) {
      let units = Number(l.qty) || 1;
      if (l.soldBy === 'weight') {
        const w = Number(l.meta?.unitWeightKg) > 0 ? Number(l.meta.unitWeightKg) : 0.1;
        units = Math.max(1, Math.ceil(Number(l.qty) / w - 1e-9));
      }
      wanted.set(String(l.productId), units);
    }
    const payload = [];
    for (const [productId, quantity] of wanted) payload.push({ retailerProductId: Number(productId), quantity, soldBy: null, type: LINE_PRODUCT, isCase: false });
    for (const l of existing) {
      const pid = String(l.retailerProductId ?? l.product?.id ?? '');
      if (pid && !wanted.has(pid)) payload.push({ retailerProductId: Number(pid), quantity: 0, soldBy: null, type: LINE_PRODUCT, isCase: false });
    }

    const saved = await jsonFetch(cartId ? `${cartsUrl}/${cartId}` : cartsUrl, {
      method: cartId ? 'PATCH' : 'POST', headers: auth(session), body: { lines: payload }, fetchFn, label: 'tivtaam save cart',
    });
    const after = (await jsonFetch(cartsUrl, { headers: auth(session), fetchFn, label: 'tivtaam read cart' }).catch(() => null)) || saved || {};
    const c = after?.cart || after || {};
    const outLines = (c.lines || []).filter(l => l.type == null || l.type === LINE_PRODUCT).map(mapLine);
    const subtotal = money(c.totalPrice ?? c.finalPrice ?? outLines.reduce((s, l) => s + (l.lineTotal || 0), 0));

    let deliveryFee = null;
    const deliveryLine = (c.lines || []).find(l => l.type === 2 || l.isDelivery || l.product?.isDeliveryProduct);
    if (deliveryLine) deliveryFee = money(deliveryLine.totalPrice ?? deliveryLine.product?.branch?.regularPrice);

    return {
      cartId: String(c.id || cartId || ''), cartUrl: `${SITE}/cart`,
      subtotal, deliveryFee, discount: money(c.totalGifts ?? null), total: null, minOrder: null,
      lines: outLines, raw: { id: c.id, lineCount: (c.lines || []).length, saved: saved?.id ?? null },
    };
  },
};
